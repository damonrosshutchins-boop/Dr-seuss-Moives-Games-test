// Seuss Search v3 dual-transport router.
//
// Scramjet gives the controller one transport, but the two engines fail in
// different places. libcurl is compact and fast for ordinary sites; Epoxy is a
// Rust/WASM TLS stack that sometimes completes handshakes libcurl's Mbed TLS
// cannot. Neither one can make a relay reach a host it cannot reach, so the
// router reports that case instead of hiding it.
//
// The important change from v2 is that a failure no longer switches every later
// request to the other engine. v2 treated any rejection as proof that Epoxy was
// broken, including an aborted image or a page that navigated away. That left
// the whole tab on libcurl, so a single cancelled request could turn every
// Discord TLS handshake into libcurl error 35.
//
// v3 instead:
//   - retries a safe request through the other engine;
//   - remembers the working engine per destination, not per tab;
//   - never retries an aborted request;
//   - keeps both engines lazy (the second module is fetched only when needed);
//   - times out a WebSocket handshake and tries the other engine once.
// OPTIONS is included: a CORS preflight has no side effect, so replaying it on
// the other engine is safe and avoids the login POST that follows it failing.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PREFERENCE_TTL_MS = 30 * 60 * 1000;
const MAX_PREFERENCES = 160;
const MAX_EVENTS = 50;
const WEBSOCKET_OPEN_TIMEOUT_MS = 15000;

function textOf(error) {
  if (!error) return "unknown error";
  if (typeof error === "string") return error;
  const name = error.name && error.name !== "Error" ? error.name + ": " : "";
  return (name + (error.message || String(error))).replace(/\s+/g, " ").trim();
}

export function isAbort(error, signal) {
  if (signal?.aborted) return true;
  if (!error) return false;
  return error.name === "AbortError" || /\babort(?:ed)?\b/i.test(textOf(error));
}

// Classifying the failure is what makes the retry useful: a TLS handshake that
// never completed did not reach the server, so even a POST could be retried
// safely, but this client only does that for safe methods anyway.
export function classifyTransportError(error) {
  const text = textOf(error).toLowerCase();
  if (/\b(?:35|ssl connect error|ssl_connect|certificate|tls|handshake|wrong version number)\b/.test(text))
    return "tls";
  if (/\b(?:28|timed out|timeout)\b/.test(text)) return "timeout";
  if (/\b(?:7|couldn't connect|connection refused|econnrefused|econnreset|enotfound|network is unreachable|socket)\b/.test(text))
    return "connect";
  if (/\b(?:wisp|websocket|relay)\b/.test(text)) return "relay";
  return "unknown";
}

export function transportErrorHelp(error, host = "this site") {
  const kind = classifyTransportError(error);
  const site = host || "this site";
  if (kind === "tls") {
    return "The TLS handshake to " + site + " did not finish. That usually means the relay's network " +
      "cannot open a clean connection to that host, not that the site rejected the address. " +
      "Seuss Search retries safe requests (GET, HEAD and OPTIONS) with the other engine; if both failed, " +
      "try Settings → Proxy engine or another relay.";
  }
  if (kind === "timeout") {
    return "The connection to " + site + " timed out before it answered. The relay may be busy, the " +
      "destination may be slow, or this network may block the relay. Try again, or switch relay in Settings.";
  }
  if (kind === "connect") {
    return "The relay could not open a TCP connection to " + site + ". The destination may be offline, " +
      "or the relay's egress may be blocked. Try another destination to check the relay, then another relay if needed.";
  }
  if (kind === "relay") {
    return "The Wisp relay connection itself failed. Check Settings → Relay and the relay's status page, then try again.";
  }
  return "Both proxy engines failed for " + site + ". The relay may be down or unable to reach that host. " +
    "Try again, choose another engine in Settings, or switch relay.";
}

function technicalSummary(error) {
  return textOf(error).replace(/^TypeError:\s*/i, "").slice(0, 240);
}

function hostKey(target) {
  try {
    const url = new URL(target?.href || String(target));
    return (url.host || url.hostname).toLowerCase();
  } catch {
    return "unknown-host";
  }
}

export class DualTransport {
  constructor({ makePrimary, makeFallback, primaryName, fallbackName, mode = "auto", onEvent } = {}) {
    if (!primaryName || !fallbackName || primaryName === fallbackName)
      throw new Error("DualTransport needs two different transport names.");
    this.names = [primaryName, fallbackName];
    this.factories = { [primaryName]: makePrimary, [fallbackName]: makeFallback };
    this.primaryName = primaryName;
    this.fallbackName = fallbackName;
    this.mode = mode;
    this.onEvent = typeof onEvent === "function" ? onEvent : null;
    this.clients = {};
    this.loading = {};
    this.preferences = new Map();
    this.events = [];
    this.ready = false;
    this.initializing = null;
  }

  // Kept for the contract the old wrapper exposed to the controller.
  get transport() { return this.primaryName; }

  otherName(name) { return name === this.primaryName ? this.fallbackName : this.primaryName; }

  note(level, message, detail = {}) {
    const event = {
      at: new Date().toISOString(),
      level,
      message: String(message).slice(0, 220),
      ...detail
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    if (level === "error") console.warn("[Seuss search]", message, detail.error || "");
    else console.info("[Seuss search]", message);
    try { this.onEvent?.(event); } catch { /* diagnostics must never break browsing */ }
  }

  async ensure(name) {
    const existing = this.clients[name];
    if (existing?.ready) return existing;
    if (!this.loading[name]) {
      const factory = this.factories[name];
      if (typeof factory !== "function") throw new Error("No factory for the " + name + " transport.");
      this.loading[name] = Promise.resolve()
        .then(factory)
        .then(client => {
          if (!client) throw new Error("The " + name + " transport did not initialize.");
          this.clients[name] = client;
          this.note("info", name + " engine ready");
          return client;
        })
        .finally(() => { delete this.loading[name]; });
    }
    return this.loading[name];
  }

  async init() {
    if (this.ready) return this;
    if (this.initializing) return this.initializing;
    this.initializing = (async () => {
      try {
        await this.ensure(this.primaryName);
      } catch (error) {
        this.note("error", this.primaryName + " could not start; trying " + this.fallbackName, {
          engine: this.primaryName,
          error: technicalSummary(error)
        });
        await this.ensure(this.fallbackName);
      }
      this.ready = true;
      return this;
    })().finally(() => { this.initializing = null; });
    return this.initializing;
  }

  preferenceFor(host) {
    const entry = this.preferences.get(host);
    if (!entry) return null;
    if (Date.now() - entry.at > PREFERENCE_TTL_MS) {
      this.preferences.delete(host);
      return null;
    }
    return entry.name;
  }

  remember(host, name) {
    if (!host || !this.names.includes(name)) return;
    // The primary engine is already the default, so remembering it for every
    // host would turn the exception map into a full destination log. Store only
    // hosts where the reserve engine is the one that worked.
    if (name === this.primaryName) {
      this.preferences.delete(host);
      return;
    }
    this.preferences.delete(host);
    this.preferences.set(host, { name, at: Date.now() });
    while (this.preferences.size > MAX_PREFERENCES)
      this.preferences.delete(this.preferences.keys().next().value);
  }

  orderFor(host) {
    const first = this.preferenceFor(host) || this.primaryName;
    return [first, this.otherName(first)];
  }

  resetPreferences() {
    this.preferences.clear();
    this.note("info", "transport preferences cleared");
  }

  // If a host fails on a non-idempotent request, the caller still errors, but the
  // next safe request to that host should start with the engine that might work.
  preferOther(host, failedName) {
    this.remember(host, this.otherName(failedName));
  }

  failure(host, engine, error) {
    const kind = classifyTransportError(error);
    this.note("error", engine + " failed for " + host + " (" + kind + ")", {
      engine, host, kind, error: technicalSummary(error)
    });
    return kind;
  }

  combinedError(host, attempts, cause) {
    const detail = attempts.map(item => item.engine + ": " + technicalSummary(item.error)).join(" | ");
    const final = new Error("Both proxy engines failed for " + host + ". " + transportErrorHelp(cause, host) +
      " Technical detail — " + detail);
    final.name = "ProxyTransportError";
    final.cause = cause;
    final.transportAttempts = attempts;
    return final;
  }

  async request(remote, method, body, headers, signal) {
    // Check before init as well as before each attempt: an already-cancelled
    // asset should not pay to load an engine or open a relay connection.
    if (signal?.aborted) {
      throw typeof DOMException === "function"
        ? new DOMException("The operation was aborted.", "AbortError")
        : Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    }
    if (!this.ready) await this.init();
    if (signal?.aborted) {
      throw typeof DOMException === "function"
        ? new DOMException("The operation was aborted.", "AbortError")
        : Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    }
    const host = hostKey(remote);
    const safe = SAFE_METHODS.has(String(method || "GET").toUpperCase());
    const attempts = [];
    let lastError = null;
    for (const name of this.orderFor(host)) {
      let client;
      try {
        client = await this.ensure(name);
      } catch (error) {
        lastError = error;
        attempts.push({ engine: name, error });
        this.failure(host, name, error);
        continue;
      }
      try {
        const response = await client.request(remote, method, body, headers, signal);
        this.remember(host, name);
        return response;
      } catch (error) {
        if (isAbort(error, signal)) throw error;
        lastError = error;
        attempts.push({ engine: name, error });
        this.failure(host, name, error);
        if (!safe) {
          this.preferOther(host, name);
          const failure = new Error(name + " could not send " + String(method || "GET") + " to " + host +
            ". " + transportErrorHelp(error, host) + " The other engine will be used for future requests to this host.");
          failure.name = "ProxyTransportError";
          failure.cause = error;
          throw failure;
        }
      }
    }
    throw this.combinedError(host, attempts, lastError);
  }

  connect(url, protocols, requestHeaders, onopen, onmessage, onclose, onerror) {
    const host = hostKey(url);
    const order = this.orderFor(host);
    let activeControls = null;
    let activeAttempt = 0;
    let opened = false;
    let finished = false;
    let token = 0;
    let timer = null;

    const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const finishWithError = (message, error) => {
      if (finished) return;
      finished = true;
      clearTimer();
      this.failure(host, "websocket", error || message);
      try { onerror(message); } catch { /* caller is gone */ }
    };
    const armTimer = () => {
      clearTimer();
      timer = setTimeout(() => {
        if (finished || opened) return;
        const name = order[activeAttempt] || "relay";
        this.note("error", "WebSocket via " + name + " timed out for " + host, { engine: name, host });
        try { activeControls?.[1]?.(1000, "timeout"); } catch {}
        tryNext(activeAttempt, new Error("WebSocket handshake timed out after " +
          Math.round(WEBSOCKET_OPEN_TIMEOUT_MS / 1000) + " seconds"));
      }, WEBSOCKET_OPEN_TIMEOUT_MS);
    };
    const tryNext = (failedIndex, cause) => {
      if (finished || opened) return;
      const next = failedIndex + 1;
      if (next >= order.length) {
        finishWithError("Both proxy engines could not open a WebSocket to " + host + ".", cause);
        return;
      }
      void start(next);
    };
    const start = async index => {
      if (finished || opened) return;
      if (index >= order.length) {
        finishWithError("Both proxy engines could not open a WebSocket to " + host + ".", new Error("WebSocket handshake failed"));
        return;
      }
      const name = order[index];
      const attempt = ++token;
      activeAttempt = index;
      armTimer();
      let client;
      try {
        client = await this.ensure(name);
      } catch (error) {
        this.failure(host, name, error);
        tryNext(index, error);
        return;
      }
      if (finished || opened || attempt !== token) return;
      let controls = null;
      try {
        controls = client.connect(url, protocols, requestHeaders,
          (protocol, extensions) => {
            if (finished || attempt !== token) return;
            opened = true;
            clearTimer();
            activeControls = controls;
            this.remember(host, name);
            this.note("info", "WebSocket via " + name + " -> " + host, { engine: name, host });
            try { onopen(protocol, extensions); } catch { /* caller is gone */ }
          },
          data => {
            if (!finished && attempt === token) {
              try { onmessage(data); } catch { /* caller is gone */ }
            }
          },
          (code, reason) => {
            if (finished || attempt !== token) return;
            if (!opened) {
              this.failure(host, name, "closed before open: " + code + " " + (reason || ""));
              try { controls?.[1]?.(1000, "switching transport"); } catch {}
              tryNext(index, "WebSocket closed before opening");
              return;
            }
            finished = true;
            clearTimer();
            try { onclose(code, reason); } catch { /* caller is gone */ }
          },
          error => {
            if (finished || attempt !== token) return;
            if (!opened) {
              this.failure(host, name, error || "WebSocket handshake failed");
              try { controls?.[1]?.(1000, "switching transport"); } catch {}
              tryNext(index, error || "WebSocket handshake failed");
              return;
            }
            finished = true;
            clearTimer();
            try { onerror(textOf(error) || "WebSocket closed with an error"); } catch { /* caller is gone */ }
          });
        activeControls = controls;
      } catch (error) {
        this.failure(host, name, error);
        tryNext(index, error);
      }
    };

    void start(0);

    return [
      data => { try { activeControls?.[0]?.(data); } catch { /* closing */ } },
      (code, reason) => {
        finished = true;
        clearTimer();
        try { activeControls?.[1]?.(code, reason); } catch { /* already closed */ }
      }
    ];
  }

  diagnostics() {
    return {
      mode: this.mode,
      primary: this.primaryName,
      fallback: this.fallbackName,
      ready: this.ready,
      loaded: Object.keys(this.clients).filter(name => this.clients[name]?.ready),
      preferences: [...this.preferences.entries()].map(([host, entry]) => ({
        host,
        engine: entry.name,
        ageSeconds: Math.max(0, Math.round((Date.now() - entry.at) / 1000))
      })),
      events: this.events.slice(-20)
    };
  }
}
