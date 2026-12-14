// Seuss Arcade relay for Cloudflare Workers.
//
// Serves the pinned, path-restricted game asset routes that used to run on
// Render, speaks Wisp v1 on /wisp/ for the Scramjet/libcurl player, and carries
// Scramjet's HTTP transport on /http for destinations that a Wisp TCP tunnel
// cannot reach. Every game file is fetched from one fixed upstream (or an
// ordered list of fixed mirrors); a visitor can never choose a host, URL or
// redirect target.
//
// Deploy:  npx wrangler deploy      (from this folder)
import { connect } from "cloudflare:sockets";
import { CallsRoom } from "../../calls-room.js";
import { loadCallsState, saveCallsState } from "./calls-store.mjs";
import { BEAMNG_PACKS_ORIGIN, beamngPackFile, beamngRange } from "./beamng-packs.mjs";

/* ---------------------------------------------------------------- relay --- */

// Advertised stream buffer depth. 64 packets stalled large responses behind the
// tunnel handshake; 512 matches the Node relay and keeps downloads flowing.
const BUFFER_PACKETS = 512;
// A TCP stream that never opens (blocked host, dead TLS handshake) would leave the
// player on its start-up banner indefinitely; fail it so the client can report.
const OPEN_TIMEOUT_MS = 20000;
const decoder = new TextDecoder();
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

const OPEN = 0x01, DATA = 0x02, CONTINUE = 0x03, CLOSE = 0x04;
const REASON = {
  unspecified: 0x01, voluntary: 0x02, network: 0x03,
  invalid: 0x41, unreachable: 0x42, timeout: 0x43, refused: 0x44,
  blocked: 0x48, throttled: 0x49
};

function isIpLiteral(host) {
  return IPV4.test(host) || (host.includes(":") && /^[0-9a-f:.]+$/i.test(host));
}

// Mirrors the Node relay's defaults: any public destination, never the private
// ranges, so an open Worker relay cannot be aimed at Cloudflare-internal or LAN
// addresses.
function isPrivateHost(host) {
  if (IPV4.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a >= 224) return true;
  }
  if (host.includes(":")) {
    const h = host.toLowerCase();
    if (h === "::" || h === "::1") return true;
    if (h.startsWith("fe80") || h.startsWith("fc") || h.startsWith("fd")) return true;
  }
  return false;
}

function frame(type, id, payload = new Uint8Array(0)) {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id, true);
  out.set(payload, 5);
  return out;
}
function continueFrame(id, remaining) {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, remaining, true);
  return frame(CONTINUE, id, payload);
}
function closeFrame(id, reason) {
  return frame(CLOSE, id, new Uint8Array([reason]));
}

function serve(server, env, state) {
  const streams = new Map();
  const allowDirectIp = env.ALLOW_DIRECT_IP === "1";
  const allowPrivate = env.ALLOW_PRIVATE_IPS === "1";

  const send = data => {
    try { server.send(data); } catch { /* socket already gone */ }
  };

  function shutdown(id, reason) {
    const stream = streams.get(id);
    if (!stream) return;
    streams.delete(id);
    try { stream.writer.abort().catch?.(() => {}); } catch {}
    try { stream.writer.close().catch?.(() => {}); } catch {}
    try { stream.socket.close(); } catch {}
    if (!stream.announced) send(closeFrame(id, reason));
    stream.announced = true;
  }

  async function open(id, payload) {
    if (payload.length < 3) return send(closeFrame(id, REASON.invalid));
    const streamType = payload[0];
    const port = new DataView(payload.buffer, payload.byteOffset).getUint16(1, true);
    const host = decoder.decode(payload.subarray(3)).trim().toLowerCase();
    if (streamType !== 0x01) return send(closeFrame(id, REASON.invalid)); // TCP only
    if (!host || port === 0) return send(closeFrame(id, REASON.invalid));
    if (isIpLiteral(host) && !allowDirectIp) return send(closeFrame(id, REASON.blocked));
    if (isPrivateHost(host) && !allowPrivate) return send(closeFrame(id, REASON.blocked));

    let socket;
    try {
      socket = connect({ hostname: host, port });
    } catch {
      return send(closeFrame(id, REASON.unreachable));
    }
    const stream = { socket, writer: socket.writable.getWriter(), announced: false };
    streams.set(id, stream);

    try {
      // Without a ceiling a stalled TLS handshake leaves the player spinning on
      // "Starting Scramjet over Wisp…" forever; tell the client instead.
      await Promise.race([
        socket.opened,
        new Promise((_, reject) => setTimeout(
          () => reject(new Error("connect timed out")), OPEN_TIMEOUT_MS))
      ]);
    } catch (error) {
      console.warn("wisp open failed", host + ":" + port, String(error));
      streams.delete(id);
      send(closeFrame(id, REASON.unreachable));
      return;
    }
    if (!streams.has(id)) return;

    // Stream-open confirmation plus the initial flow-control window.
    send(continueFrame(id, BUFFER_PACKETS));

    const pump = socket.readable.pipeTo(new WritableStream({
      write(chunk) {
        if (!streams.has(id)) return;
        send(frame(DATA, id, new Uint8Array(chunk)));
      },
      close() { shutdown(id, REASON.voluntary); },
      abort() { shutdown(id, REASON.network); }
    })).catch(error => { console.warn("wisp read failed", String(error)); shutdown(id, REASON.network); });
    // Durable Object I/O is cancelled when the triggering handler returns, so the
    // read pump is registered with waitUntil to keep the stream alive.
    state?.waitUntil?.(pump.catch(() => {}));
  }

  server.addEventListener("message", event => {
    if (typeof event.data === "string") return;
    const bytes = new Uint8Array(event.data);
    if (bytes.length < 5) return;
    const type = bytes[0];
    const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, true);
    const payload = bytes.subarray(5);

    if (type === OPEN) { open(id, payload); return; }
    if (type === DATA) {
      const stream = streams.get(id);
      if (!stream) { send(closeFrame(id, REASON.invalid)); return; }
      stream.writer.write(payload.slice()).catch(error => { console.warn("wisp write failed", String(error)); shutdown(id, REASON.network); })
        .finally(() => { if (streams.has(id)) send(continueFrame(id, BUFFER_PACKETS)); });
      return;
    }
    if (type === CLOSE) shutdown(id, payload[0] || REASON.voluntary);
    // CONTINUE from the client only matters for server-side flow control, which
    // this relay does not throttle.
  });

  server.addEventListener("close", () => {
    for (const id of [...streams.keys()]) shutdown(id, REASON.voluntary);
  });

  // Wisp v1: the server opens with a CONTINUE on stream 0 carrying the buffer size.
  send(continueFrame(0, BUFFER_PACKETS));
}

export class WispRelay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }
  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    serve(server, this.env, this.state);
    return new Response(null, { status: 101, webSocket: client });
  }
}

// Seuss Calls' single global room. Every visitor joins this one Durable Object,
// which keeps the #global history, the username list and the voice presence used
// for WebRTC signaling. CallsRoom is shared with the local dev server.
export class CallsRoomServer {
  constructor(state, env) {
    this.state = state;
    this.sockets = new Map();
    this.room = new CallsRoom({
      send: (id, message) => {
        const socket = this.sockets.get(id);
        if (!socket) return;
        try {
          socket.send(JSON.stringify(message));
        } catch {
          this.sockets.delete(id);
        }
      },
      close: (id, reason) => {
        const socket = this.sockets.get(id);
        if (!socket) return;
        this.sockets.delete(id);
        try {
          socket.close(4001, String(reason || "closed").slice(0, 100));
        } catch {
          // Already gone.
        }
      },
      isOpen: id => this.sockets.has(id),
      saveState: payload => saveCallsState(this.state.storage, payload),
      adminPassword: env.ADMIN_PASSWORD || "",
      superadminPassword: env.SUPERADMIN_PASSWORD || "",
      headDevCode: env.HEAD_DEV_CODE || ""
    });
    // Accounts, sessions and bans live in Durable Object storage, so a reload,
    // a reconnect or a Durable Object restart sees the same room. The old
    // pre-accounts build stored just the chat under "history"; carry it over.
    this.ready = Promise.all([
      loadCallsState(this.state.storage),
      this.state.storage.get("history")
    ]).then(([saved, legacy]) => {
      if (saved && typeof saved === "object") this.room.restore(saved);
      else if (Array.isArray(legacy)) this.room.restore({ history: legacy });
    });
    // A load failure must not be treated as an empty room: the first join would
    // persist over good state. Keep the rejection observable and fail requests.
    this.ready.catch(error => {
      if (typeof console !== "undefined") console.error("Seuss Calls state load failed:", String(error));
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/session") {
      try {
        await this.ready;
      } catch {
        return new Response("unavailable", { status: 503, headers: { "cache-control": "no-store" } });
      }
      const token = url.searchParams.get("token") || "";
      return new Response(JSON.stringify({ ok: this.room.hasSession(token) }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
    if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade\n", { status: 426 });
    }
    try {
      await this.ready;
    } catch {
      return new Response("Calls state is temporarily unavailable\n", { status: 503, headers: { "Retry-After": "30" } });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const id = crypto.randomUUID();
    this.sockets.set(id, server);
    const leave = () => {
      this.sockets.delete(id);
      this.room.leave(id);
    };
    server.addEventListener("message", event => {
      void Promise.resolve(this.room.handle(id, event.data)).catch(() => {});
    });
    server.addEventListener("close", leave);
    server.addEventListener("error", leave);
    return new Response(null, { status: 101, webSocket: client });
  }
}

/* --------------------------------------------------------------- policy --- */

const PAGES_ORIGIN = "https://damonrosshutchins-boop.github.io";
const PAGES_SITE = PAGES_ORIGIN + "/Dr-seuss-Moives-Games-test";
const SELF_ORIGIN = "https://seuss-arcade-relay.damonrosshutchins.workers.dev";
const BEAMNG_PACK_ROUTE = "/approved-games/beamng/packs/";

function isAllowedOrigin(origin, env) {
  if (!origin) return true; // same-origin requests carry no Origin header
  if (origin === PAGES_ORIGIN || origin === SELF_ORIGIN) return true;
  const configured = (env.ALLOWED_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
  if (configured.includes(origin)) return true;
  // Local preview servers only, never a public host.
  return /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin);
}

function denyOrigin(request, env) {
  if (isAllowedOrigin(request.headers.get("Origin"), env)) return null;
  return new Response("Unapproved arcade origin\n", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
  });
}

function corsHeaders(request, extra = {}) {
  const headers = new Headers(extra);
  const origin = request.headers.get("Origin");
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("vary", "Origin");
  }
  headers.set("cross-origin-resource-policy", "cross-origin");
  return headers;
}

// Every /approved-* answer needs the arcade Origin echoed back, including JSON
// status replies and error bodies: the launchers check those with fetch().
function withCors(request, response) {
  const origin = request.headers.get("Origin");
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function preflight(request) {
  const headers = corsHeaders(request, {
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers": "Range, Content-Type, Authorization",
    "access-control-max-age": "3600"
  });
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 204, headers });
}

function bearerToken(request) {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || "");
  return match ? match[1].trim() : "";
}

function textError(status, message) {
  return new Response(message + "\n", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
  });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

/* ------------------------------------------------------------- TURN relay --- */

// Cloudflare Realtime TURN credentials are short-lived (48 hours maximum). The
// TURN key stays in Worker secrets; only the generated username/credential goes
// to the browser. TURN_ICE_SERVERS can also hold a JSON array for a self-hosted
// coturn deployment. STUN is always included so a room still works when TURN is
// not configured.
const TURN_STUN = [
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.l.google.com:19302" }
];
let turnCache = null;

function normalizeIceServers(value) {
  const list = Array.isArray(value) ? value : (value && Array.isArray(value.iceServers) ? value.iceServers : []);
  return list.filter(entry => entry && (typeof entry === "string" || Array.isArray(entry.urls) || typeof entry.urls === "string"))
    .map(entry => typeof entry === "string" ? { urls: entry } : {
      urls: entry.urls,
      ...(entry.username ? { username: String(entry.username) } : {}),
      ...(entry.credential ? { credential: String(entry.credential) } : {})
    });
}

async function turnServers(env) {
  if (turnCache && turnCache.until > Date.now()) return turnCache.servers;
  const configured = (() => {
    if (env.TURN_ICE_SERVERS) {
      try { return normalizeIceServers(JSON.parse(env.TURN_ICE_SERVERS)); } catch { return []; }
    }
    if (env.TURN_URL) {
      return [{ urls: env.TURN_URL, username: env.TURN_USERNAME || "", credential: env.TURN_CREDENTIAL || "" }];
    }
    return [];
  })();
  const servers = [...TURN_STUN, ...configured];
  let until = Date.now() + 60 * 1000;
  if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
    try {
      const response = await fetch(
        "https://rtc.live.cloudflare.com/v1/turn/keys/" + encodeURIComponent(env.TURN_KEY_ID) + "/credentials/generate-ice-servers",
        {
          method: "POST",
          headers: { authorization: "Bearer " + env.TURN_KEY_API_TOKEN, "content-type": "application/json" },
          body: JSON.stringify({ ttl: 7200 }),
          signal: AbortSignal.timeout(4500)
        }
      );
      if (response.ok) {
        const generated = normalizeIceServers(await response.json());
        // Port 53 is blocked by Chrome and many ISPs; do not advertise it.
        const usable = generated.filter(entry => !JSON.stringify(entry.urls).includes(":53"));
        if (usable.length) {
          servers.push(...usable);
          // Refresh a little before the two-hour credential expires.
          until = Date.now() + 90 * 60 * 1000;
        }
      } else {
        console.warn("TURN credential request failed", response.status);
      }
    } catch (error) {
      console.warn("TURN credential request failed", String(error));
    }
  }
  turnCache = { servers, until };
  return servers;
}

async function turnResponse(request, env) {
  const servers = await turnServers(env);
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff"
  });
  const origin = request.headers.get("Origin");
  if (origin && isAllowedOrigin(origin, env)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("vary", "Origin");
  }
  const hasRelay = servers.some(entry => (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
    .some(url => typeof url === "string" && /^turns?:/i.test(url)));
  return new Response(JSON.stringify({ iceServers: servers, relay: hasRelay }), { status: 200, headers });
}

function mimeFor(file, fallback = "application/octet-stream") {
  const lower = String(file).toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json; charset=utf-8";
  if (lower.endsWith(".wasm")) return "application/wasm";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".xml")) return "application/xml; charset=utf-8";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".unityweb") || lower.endsWith(".data") || lower.endsWith(".pck")) return "application/octet-stream";
  return fallback;
}

/* ------------------------------------------------------------- fetching --- */

const RANGE = /^bytes=\d*-\d*$/;

// One pinned upstream file, streamed back through the Worker. Returns null only
// when the transport itself failed, so the caller can try its next fixed mirror.
// Workers only implement "follow" and "manual"; "manual" plus a status check keeps
// the no-redirect rule the Node service had with redirect: "manual".
async function attemptPinned(request, upstreamUrl, options = {}) {
  const {
    mime, cache = "public, max-age=3600", timeout = 30000,
    forwardRange = true, headers: extraHeaders = {}, statusIfMissing = 502
  } = options;
  const headers = new Headers(extraHeaders);
  headers.set("accept-encoding", "identity");
  const range = request.headers.get("Range");
  if (range && forwardRange) {
    if (!RANGE.test(range)) return textError(416, "Unsupported byte range");
    headers.set("range", range);
  }

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeout)
    });
  } catch (error) {
    console.warn("pinned fetch failed", new URL(upstreamUrl).hostname, new URL(upstreamUrl).pathname, String(error));
    return null;
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The approved game source redirected; redirects are not followed.");
  }

  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    console.warn("pinned upstream status", upstream.status, new URL(upstreamUrl).hostname, new URL(upstreamUrl).pathname);
    return textError(statusIfMissing, "Approved game file unavailable at its source (" + upstream.status + ")");
  }

  const out = corsHeaders(request, {
    "content-type": mime || upstream.headers.get("content-type") || "application/octet-stream",
    "cache-control": cache,
    "x-content-type-options": "nosniff"
  });
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) out.set("content-range", contentRange);
  const acceptRanges = upstream.headers.get("accept-ranges");
  if (acceptRanges) out.set("accept-ranges", acceptRanges);
  // Only a byte-range reply has a body whose length we can safely restate.
  if (upstream.status === 206) {
    const length = upstream.headers.get("content-length");
    if (length) out.set("content-length", length);
  }
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// Always answers with a Response: a transport failure becomes a 502.
async function fetchPinned(request, upstreamUrl, options = {}) {
  const response = await attemptPinned(request, upstreamUrl, options);
  return response || textError(502, "The approved game's source server could not be reached.");
}

// BeamNG's loader reads 8 MiB slices from fixed pack files. Hugging Face
// answers with a redirect to its CDN, so this route follows that redirect (the
// destination is chosen by the fixed upstream, never by the visitor) and
// preserves Range/206 so a 21 GB pack is never downloaded just to read a slice.
async function serveBeamngPack(request, url) {
  const raw = url.pathname.slice(BEAMNG_PACK_ROUTE.length);
  const file = beamngPackFile(raw);
  if (!file) return textError(404, "Not an approved BeamNG pack file");
  const range = beamngRange(request.headers.get("Range"));
  if (range === null) return textError(416, "Unsupported byte range");
  if (file.endsWith(".bin") && !range) return textError(416, "A bounded byte range is required for BeamNG packs");
  const headers = new Headers({ "accept-encoding": "identity" });
  if (range) headers.set("range", range);
  let upstream;
  try {
    upstream = await fetch(BEAMNG_PACKS_ORIGIN + file, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(180000)
    });
  } catch (error) {
    console.warn("BeamNG pack fetch failed", file, String(error));
    return textError(502, "The BeamNG pack source could not be reached");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    console.warn("BeamNG pack upstream status", upstream.status, file);
    return textError(upstream.status === 416 ? 416 : 502, "BeamNG pack unavailable at its source (" + upstream.status + ")");
  }
  if (range && upstream.status !== 206) {
    try { await upstream.body?.cancel(); } catch {}
    console.warn("BeamNG pack ignored Range", file, upstream.status);
    return textError(502, "The BeamNG pack source did not honor the byte range");
  }
  const out = corsHeaders(request, {
    "content-type": upstream.headers.get("content-type") || "application/octet-stream",
    "cache-control": file.endsWith("index.bng") ? "public, max-age=3600" : "public, max-age=86400",
    "x-content-type-options": "nosniff"
  });
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) out.set("content-range", contentRange);
  const acceptRanges = upstream.headers.get("accept-ranges");
  if (acceptRanges) out.set("accept-ranges", acceptRanges);
  if (upstream.status === 206) {
    const length = upstream.headers.get("content-length");
    if (length) out.set("content-length", length);
  }
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// Try each fixed mirror in order; the last failure is reported.
async function fetchPinnedWithFallback(request, sources, options = {}) {
  let last = null;
  for (const source of sources) {
    const response = await attemptPinned(request, source, options);
    if (!response) continue;
    if (response.status !== 502 && response.status !== 416) return response;
    last = response;
  }
  return last || textError(502, "The approved game's source server could not be reached.");
}

// Concatenate several pinned bodies into one response, as the Ocarina ROM and
// the UwU Client HTML both need.
function concatBodies(bodies) {
  return new ReadableStream({
    async start(controller) {
      try {
        for (const body of bodies) {
          const reader = body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              controller.enqueue(value);
            }
          } finally {
            reader.releaseLock();
          }
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    }
  });
}

async function streamSequence(request, urls, options = {}) {
  const bodies = [];
  if (request.method === "HEAD") {
    // Probe every part without downloading them, so a broken source still
    // reports 502 rather than a convincing 200.
    const checks = await checkUrls(request, urls, options.timeout || 120000);
    if (checks.some(check => !check.ok)) return textError(502, "Approved game source unavailable");
    const headHeaders = corsHeaders(request, {
      "content-type": options.mime || "application/octet-stream",
      "cache-control": options.cache || "public, max-age=3600",
      "x-content-type-options": "nosniff"
    });
    if (options.acceptRanges === false) headHeaders.set("accept-ranges", "none");
    return new Response(null, { status: 200, headers: headHeaders });
  }
  for (const url of urls) {
    let upstream;
    try {
      upstream = await fetch(url, {
        headers: { "accept-encoding": "identity" },
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeout || 120000)
      });
    } catch (error) {
      for (const body of bodies) { try { await body.cancel(); } catch {} }
      return textError(502, "Approved game source unavailable (network error)");
    }
    if (!upstream.ok || !upstream.body) {
      for (const body of bodies) { try { await body.cancel(); } catch {} }
      return textError(502, "Approved game source unavailable (" + upstream.status + ")");
    }
    bodies.push(upstream.body);
  }
  const headers = corsHeaders(request, {
    "content-type": options.mime || "application/octet-stream",
    "cache-control": options.cache || "public, max-age=3600",
    "x-content-type-options": "nosniff"
  });
  if (options.acceptRanges === false) headers.set("accept-ranges", "none");
  return new Response(concatBodies(bodies), { status: 200, headers });
}

async function checkUrls(request, urls, timeout = 30000) {
  const checks = await Promise.all(urls.map(async url => {
    try {
      const response = await fetch(url, {
        method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeout)
      });
      try { await response.body?.cancel(); } catch {}
      return { file: url.split("/").slice(-1)[0], ok: response.ok, status: response.status };
    } catch {
      return { file: url.split("/").slice(-1)[0], ok: false, status: 0 };
    }
  }));
  return checks;
}

function safeAssetPath(raw) {
  let file;
  try { file = decodeURIComponent(raw || ""); } catch { return null; }
  if (!file || file.length > 400 || file.startsWith("/") || file.includes("//") ||
      file.includes("\\") || file.split("/").some(part => !part || part === "." || part === "..")) return null;
  if (!/^[A-Za-z0-9._/()# %@+-]+$/.test(file)) return null;
  return file;
}

function encodePath(file) {
  return file.split("/").map(encodeURIComponent).join("/");
}

/* --------------------------------------------------------- pinned sources --- */

const balatroAssets = new Set([
  "manifest.json", "love.js", "love.wasm", "game.js",
  ...Array.from({ length: 7 }, (_, i) => "game-" + String(i).padStart(2, "0") + ".bin")
]);
const balatroRoot = "https://cdn.jsdelivr.net/gh/3cfl/balatro-webport@cb01302a4ee9d3712676daa7a8bf58e04f9e8fa8/";

const cheeseRoot = "https://raw.githubusercontent.com/SomeRandomFella/portsandrips/9546494b3052e8e078fb28df7430ac35f42a8787/CheeseRollingWeb/";
const cheeseAllowedFiles = new Set([
  "index.html",
  "manifest.webmanifest",
  "ServiceWorker.js",
  "Build/CheeseRollingWeb.loader.js",
  "Build/CheeseRollingWeb.framework.js",
  "Build/CheeseRollingWeb.data.part001",
  "Build/CheeseRollingWeb.data.part002",
  "Build/CheeseRollingWeb.data.part003",
  "Build/CheeseRollingWeb.data.part004",
  "Build/CheeseRollingWeb.data.part005",
  "Build/CheeseRollingWeb.wasm.part001",
  "Build/CheeseRollingWeb.wasm.part002",
  "TemplateData/favicon.ico",
  "TemplateData/style.css",
  "TemplateData/progress-bar-empty-dark.png",
  "TemplateData/progress-bar-empty-light.png",
  "TemplateData/progress-bar-full-dark.png",
  "TemplateData/progress-bar-full-light.png",
  "TemplateData/unity-logo-dark.png",
  "TemplateData/unity-logo-light.png",
  "TemplateData/icons/unity-logo-dark.png",
  "TemplateData/icons/unity-logo-light.png"
]);
const cheeseCheckFiles = ["index.html", "Build/CheeseRollingWeb.loader.js", "Build/CheeseRollingWeb.data.part001"];

const horizonRoot = "https://raw.githubusercontent.com/AlexBoops/mc-rust-onweb/b21a7ae704b415182631429a7e71c797287661df/";

const mc18WurstxCommit = "c2632e45234d3226e5a591462d63b8e9b7b40944";
const mc18WurstxURL = "https://raw.githubusercontent.com/DhyeyTheEaglercrafter/WurstX-A-Ported-Hacked-Client/" + mc18WurstxCommit + "/wurstx.html";
const mc18Sources = new Map([
  ["minecraft-18-wrust", {
    url: mc18WurstxURL,
    filename: "wurstx.html",
    expectedSize: 16017838
  }],
  ["minecraft-18-mods", {
    id: "17mqNnsALl6ZvDVOtarz4EuP5pS8E4-R9",
    filename: "cleaglerforge.html",
    expectedSize: 1035
  }]
]);
const mc18ForgeCommit = "ba062f533d86966ff2bcddec4f5859aab7c23346";
const mc18ForgeBase = "https://cdn.jsdelivr.net/gh/shayderrr/eaglercraft@" + mc18ForgeCommit + "/PineTools.com_files/cleaglerforge.html.part";
const mc18ForgeRoute = "/approved-games/minecraft-18-mods/assets/forge-part";
function mc18DriveURL(item) {
  const url = new URL("https://drive.usercontent.google.com/download");
  url.searchParams.set("id", item.id);
  url.searchParams.set("export", "download");
  url.searchParams.set("confirm", "t");
  return url.href;
}
const mc18SourceURL = (item) => item.url || mc18DriveURL(item);

// Pinned by commit: the branch moves, so `@main` would let the upstream repo
// swap the game's files (and its manifest) without any change here.
const oneVOneCommit = "af28b6e4c6ac08827a3404d33defd626cd236f74";
const importedAssetRoots = Object.freeze({
  "emu": "https://cdn.jsdelivr.net/gh/bubblfan/emu@main/",
  // Pinned release, not /stable/: the emulator script and its core data must
  // not change under a launcher that was built against one version.
  "emu-4.2.3": "https://cdn.emulatorjs.org/4.2.3/data/",
  "1v1": "https://cdn.jsdelivr.net/gh/n-101-1/1@" + oneVOneCommit + "/"
});
const importedExactAssets=Object.freeze({
  "tomb-mask/UnityLoader.js":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/UnityLoader.js",
  "tomb-mask/totm.json":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/totm.json",
  "tomb-mask/totm.data.unityweb":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/totm.data.unityweb",
  "tomb-mask/totm.wasm.code.unityweb":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/totm.wasm.code.unityweb",
  "tomb-mask/totm.wasm.framework.unityweb":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/totm.wasm.framework.unityweb",
  "tomb-mask/UnityProgress.js":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/UnityProgress.js",
  "tomb-mask/style.css":"https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/style.css",
  "snow-rider/Build/UnityLoader.js":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/Build/UnityLoader.js",
  "snow-rider/Build/SnowRider3D-gd-1.json":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/Build/SnowRider3D-gd-1.json",
  "snow-rider/Build/SnowRider3D-gd-1.data.unityweb":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/Build/SnowRider3D-gd-1.data.unityweb",
  "snow-rider/Build/SnowRider3D-gd-1.wasm.code.unityweb":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/Build/SnowRider3D-gd-1.wasm.code.unityweb",
  "snow-rider/Build/SnowRider3D-gd-1.wasm.framework.unityweb.js":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/Build/SnowRider3D-gd-1.wasm.framework.unityweb.js",
  "snow-rider/Build/SnowRider3D-gd-1.wasm.framework.unityweb":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/Build/SnowRider3D-gd-1.wasm.framework.unityweb",
  "snow-rider/TemplateData/UnityProgress.js":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/TemplateData/UnityProgress.js",
  "snow-rider/TemplateData/style.css":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/TemplateData/style.css",
  "snow-rider/TemplateData/logo.png":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/TemplateData/logo.png",
  "snow-rider/TemplateData/gears.gif":"https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/TemplateData/gears.gif",
  "run2/Run2.swf":"https://cdn.jsdelivr.net/gh/bubbls/UGS-file-encryption@f69cc42a2ca577ff18acdf1158d3dc6940afd3d3/Run2.swf",
  "run2/ruffle.js":"https://cdn.jsdelivr.net/npm/@ruffle-rs/ruffle@0.2.0-nightly.2025.10.2/ruffle.js",
  "run2/core.ruffle.9085ee9763de4e85853c.js":"https://cdn.jsdelivr.net/npm/@ruffle-rs/ruffle@0.2.0-nightly.2025.10.2/core.ruffle.9085ee9763de4e85853c.js",
  "run2/core.ruffle.ae1054522f49580946c0.js":"https://cdn.jsdelivr.net/npm/@ruffle-rs/ruffle@0.2.0-nightly.2025.10.2/core.ruffle.ae1054522f49580946c0.js",
  "run2/4d882486fa9bfce731b9.wasm":"https://cdn.jsdelivr.net/npm/@ruffle-rs/ruffle@0.2.0-nightly.2025.10.2/4d882486fa9bfce731b9.wasm",
  "run2/f7f28eb60b84863611ca.wasm":"https://cdn.jsdelivr.net/npm/@ruffle-rs/ruffle@0.2.0-nightly.2025.10.2/f7f28eb60b84863611ca.wasm",
  "zelda-oot/rom.n64.part1":"https://cdn.jsdelivr.net/gh/bubbls/ugss@ffa46738ce21236742f4a44db08d87160fed6c7d/ocarinaoftime/Legend%20of%20Zelda%2C%20The%20-%20Ocarina%20of%20Time%20(USA).n64.part1",
  "zelda-oot/rom.n64.part2":"https://cdn.jsdelivr.net/gh/bubbls/ugss@ffa46738ce21236742f4a44db08d87160fed6c7d/ocarinaoftime/Legend%20of%20Zelda%2C%20The%20-%20Ocarina%20of%20Time%20(USA).n64.part2",
  "centipede/rom.zip":"https://cdn.jsdelivr.net/gh/ap-math-class/exams@main/mame/centiped.zip",
  "fnae/Build/fnae.loader.js":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.loader.js",
  "fnae/Build/fnae.framework.js":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.framework.js",
  "fnae/TemplateData/style.css":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/style.css",
  "fnae/TemplateData/favicon.ico":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/favicon.ico",
  "fnae/TemplateData/progress-bar-empty-dark.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/progress-bar-empty-dark.png",
  "fnae/TemplateData/progress-bar-empty-light.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/progress-bar-empty-light.png",
  "fnae/TemplateData/progress-bar-full-dark.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/progress-bar-full-dark.png",
  "fnae/TemplateData/progress-bar-full-light.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/progress-bar-full-light.png",
  "fnae/TemplateData/unity-logo-dark.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/unity-logo-dark.png",
  "fnae/TemplateData/unity-logo-light.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/unity-logo-light.png",
  "fnae/TemplateData/webmemd-icon.png":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/TemplateData/webmemd-icon.png",
  "fnae/StreamingAssets/UnityServicesProjectConfiguration.json":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/StreamingAssets/UnityServicesProjectConfiguration.json",
  "fnae/Build/fnae.data.part1":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.data.part1",
  "fnae/Build/fnae.data.part2":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.data.part2",
  "fnae/Build/fnae.data.part3":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.data.part3",
  "fnae/Build/fnae.wasm.part1":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.wasm.part1",
  "fnae/Build/fnae.wasm.part2":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/Build/fnae.wasm.part2",
  "fnae/StreamingAssets/202512191935.webm.part1":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/StreamingAssets/202512191935.webm.part1",
  "fnae/StreamingAssets/202512191935.webm.part2":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/StreamingAssets/202512191935.webm.part2",
  "fnae/StreamingAssets/202512191935.webm.part3":"https://cdn.jsdelivr.net/gh/web-ports/fnae@afd4e5071add297d6169665a4f999d62f312532e/StreamingAssets/202512191935.webm.part3",
  "mario-kart/rom.zip":"https://cdn.jsdelivr.net/gh/a456pur/seraph@ae2fcc6d6a9cd051654fcc0519080db1f79cf2a7/games/mariokart64/mariokart64.zip",
});

const uwuClientParts = [
  "https://cdn.jsdelivr.net/gh/shayderrr/eaglercraft@ba062f533d86966ff2bcddec4f5859aab7c23346/uwuclient/cluwuclient.html.part1",
  "https://cdn.jsdelivr.net/gh/shayderrr/eaglercraft@ba062f533d86966ff2bcddec4f5859aab7c23346/uwuclient/cluwuclient.html.part2"
];

const btd6Commit = "9546494b3052e8e078fb28df7430ac35f42a8787";
const btd6Primary = "https://cdn.jsdelivr.net/gh/SomeRandomFella/portsandrips@" + btd6Commit + "/btd6/";
const btd6Fallback = "https://raw.githubusercontent.com/SomeRandomFella/portsandrips/" + btd6Commit + "/btd6/";

const repoHalloweenCommit = "edd5e11fae76bfe8966633f19a6e43935874a8b4";
const repoHalloweenCdn = "https://cdn.jsdelivr.net/gh/Vanta-git/repo-halloween-v1@" + repoHalloweenCommit + "/";
const repoHalloweenRaw = "https://raw.githubusercontent.com/Vanta-git/repo-halloween-v1/" + repoHalloweenCommit + "/";

const gartenCommit = "a82c94ea3e9a2f2cbc2e1d925007947134b4f156";
const gartenCdn = "https://cdn.jsdelivr.net/gh/web-ports/garten-of-banban@" + gartenCommit + "/";
const gartenRaw = "https://raw.githubusercontent.com/web-ports/garten-of-banban/" + gartenCommit + "/";
const gartenFiles=new Set(["game/clay/content/paks/clay-windows.pak.0","game/clay/content/paks/clay-windows.pak.1","game/clay/content/paks/clay-windows.ucas.0","game/clay/content/paks/clay-windows.ucas.1","game/clay/content/paks/clay-windows.ucas.10","game/clay/content/paks/clay-windows.ucas.11","game/clay/content/paks/clay-windows.ucas.12","game/clay/content/paks/clay-windows.ucas.13","game/clay/content/paks/clay-windows.ucas.2","game/clay/content/paks/clay-windows.ucas.3","game/clay/content/paks/clay-windows.ucas.4","game/clay/content/paks/clay-windows.ucas.5","game/clay/content/paks/clay-windows.ucas.6","game/clay/content/paks/clay-windows.ucas.7","game/clay/content/paks/clay-windows.ucas.8","game/clay/content/paks/clay-windows.ucas.9","game/clay/content/paks/clay-windows.utoc.0","game/clay/content/paks/global.ucas.0","game/clay/content/paks/global.utoc.0","game/clay/content/paks/zzz_breadbb_p.pak.0","game/clay/content/paks/zzz_breadbb_p.ucas.0","game/clay/content/paks/zzz_breadbb_p.utoc.0","game/engine/content/slate/cursor/invisible.cur.0","gbb.js","gbb.wasm.part1","gbb.wasm.part10","gbb.wasm.part11","gbb.wasm.part12","gbb.wasm.part13","gbb.wasm.part14","gbb.wasm.part15","gbb.wasm.part16","gbb.wasm.part17","gbb.wasm.part18","gbb.wasm.part19","gbb.wasm.part2","gbb.wasm.part20","gbb.wasm.part21","gbb.wasm.part3","gbb.wasm.part4","gbb.wasm.part5","gbb.wasm.part6","gbb.wasm.part7","gbb.wasm.part8","gbb.wasm.part9","gbb_fflean.1.wasm.part1","gbb_fflean.1.wasm.part2","gbb_fflean.1.wasm.part3","gbb_fflean.1.wasm.part4","gbb_fflean.2.wasm.part1","gbb_fflean.2.wasm.part2","gbb_fflean.2.wasm.part3","gbb_fflean.2.wasm.part4","gbb_fflean.3.wasm.part1","gbb_fflean.3.wasm.part2","gbb_fflean.3.wasm.part3","gbb_fflean.3.wasm.part4","gbb_fflean.4.wasm.part1","gbb_fflean.4.wasm.part2","gbb_fflean.4.wasm.part3","gbb_fflean.4.wasm.part4","gbb_fflean.5.wasm.part1","gbb_fflean.5.wasm.part2","gbb_fflean.5.wasm.part3","gbb_fflean.5.wasm.part4","gbb_fflean.js","gbb_fflean.wasm.part1","gbb_fflean.wasm.part2","gbb_fflean.wasm.part3","gbb_fflean.wasm.part4","gbb_gfx.js","gbb_gfx.wasm","gfx_worker.js","image.bin.part1","image.bin.part2","image.bin.part3","image.bin.part4","image.bin.part5","image.bin.part6","image.bin.part7","image.bin.part8","image.bin.part9","manifest.json","preload.json","programs.json","range_cache.js","seed.json","shadow_store.js","split-assets.json","split-loader.js"]);

const gambleCommit = "d7b3ac61ce6d2cb98e212dfa01ba0df413539a53";
const gambleCdn = "https://cdn.jsdelivr.net/gh/Camzzz-vrgt/gamble-with-your-friends-web@" + gambleCommit + "/game/";
const gambleRaw = "https://raw.githubusercontent.com/Camzzz-vrgt/gamble-with-your-friends-web/" + gambleCommit + "/game/";
const gambleRoute = "/approved-games/gamble-with-your-friends/";

const buckshotCommit = "f8a263b4da11c181e02e31086e5a5c8bc2dd1457";
const buckshotCdn = "https://cdn.jsdelivr.net/gh/Random-Red-Dude-809-4456/buckshot@" + buckshotCommit + "/";
const buckshotRaw = "https://raw.githubusercontent.com/Random-Red-Dude-809-4456/buckshot/" + buckshotCommit + "/";
const buckshotRoute = "/approved-games/buckshot/";
const buckshotFiles = new Set([
  "index.html", "main.js", "style.css", "buckshot-roulette.js",
  "buckshot-roulette.icon.png", "buckshot-roulette.apple-touch-icon.png",
  "buckshot-roulette.png", "buckshot-roulette.audio.worklet.js",
  "buckshot-roulette.audio.position.worklet.js"
]);

// PvZ Portable is one WebAssembly engine plus three 20 MiB resource parts. The
// launcher asks this route for every file so no game byte comes straight from
// jsDelivr, and the fork is pinned so a new upstream commit cannot change the
// engine under an already-tested one.
const pvzCommit = "d564969abc589bb540878d456fa01c8f4cdfcf29";
const pvzCdn = "https://cdn.jsdelivr.net/gh/linkawaken1979-alt/PvZ-GOTY-on-the-Web@" + pvzCommit + "/";
const pvzRaw = "https://raw.githubusercontent.com/linkawaken1979-alt/PvZ-GOTY-on-the-Web/" + pvzCommit + "/";
const pvzRoute = "/approved-games/pvz-portable/";
const pvzJszip = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";

function approvedPvzFile(raw) {
  const file = safeAssetPath(raw || "");
  if (!file) return null;
  if (file === "pvz-portable.js" || file === "pvz-portable.wasm" || file === "jszip.min.js") return file;
  const part = file.match(/^game-files\/game\.zip\.(\d{3})$/);
  if (part && Number(part[1]) <= 2) return file;
  return null;
}
// Four Unity ports used to pull their builds straight from a third-party CDN.
// Each mirror below is pinned to one commit and only serves paths inside that
// commit, so every game file reaches the browser through this Worker.
const unityMirrors = Object.freeze({
  "peak": {
    cdn: "https://cdn.jsdelivr.net/gh/skibbsz/jsdelivr-cdns@d4ce675e5ab1bddd8ef03994129d31a8c8b34c67/peak/",
    raw: "https://raw.githubusercontent.com/skibbsz/jsdelivr-cdns/d4ce675e5ab1bddd8ef03994129d31a8c8b34c67/peak/"
  },
  "slimeranch": {
    cdn: "https://cdn.jsdelivr.net/gh/reeyuki/SlimeRanch@eb5348fe5a0f17956daaea873fb161c7142ed0a7/",
    raw: "https://raw.githubusercontent.com/reeyuki/SlimeRanch/eb5348fe5a0f17956daaea873fb161c7142ed0a7/"
  },
  "lobcorp": {
    cdn: "https://cdn.jsdelivr.net/gh/Reeyuki/lobcorp@a8815a5edf746b24ebd8028273c4de80c8f67821/",
    raw: "https://raw.githubusercontent.com/Reeyuki/lobcorp/a8815a5edf746b24ebd8028273c4de80c8f67821/"
  },
  "plague-inc": {
    cdn: "https://cdn.jsdelivr.net/gh/Reeyuki/PlagueIncEvolved@79306ef07b5456ebdc6d25dc023aa61184c1ae27/",
    raw: "https://raw.githubusercontent.com/Reeyuki/PlagueIncEvolved/79306ef07b5456ebdc6d25dc023aa61184c1ae27/"
  },
  "tabs": {
    cdn: "https://cdn.jsdelivr.net/gh/reeyuki/tabs@631e27caca8f082cd60c8d374f7a7a96d422e26f/",
    raw: "https://raw.githubusercontent.com/reeyuki/tabs/631e27caca8f082cd60c8d374f7a7a96d422e26f/"
  }
});
const UNITY_MIRROR_DIRS = new Set(["Build", "StreamingAssets", "TemplateData"]);

function approvedUnityMirrorFile(raw) {
  const file = safeAssetPath(raw || "index.html");
  if (!file) return null;
  const slash = file.indexOf("/");
  if (slash < 0) return file;
  return UNITY_MIRROR_DIRS.has(file.slice(0, slash)) ? file : null;
}

/* ------------------------------------------------------------- rewrites --- */

/* -------------------------------------------------------------- routing --- */

function approvedGambleFile(raw) {
  const file = safeAssetPath(raw || "index.html") || null;
  if (!file) return null;
  if (["index.html", "Build/build.loader.js", "Build/build.framework.js",
    "assets/port-by-camzzz.png", "StreamingAssets/aa/catalog.bin",
    "StreamingAssets/aa/catalog.hash", "StreamingAssets/aa/settings.json"].includes(file)) return file;
  const chunk = file.match(/^chunks\/build\.(data|wasm)\.part(\d{3})$/);
  if (chunk) {
    const lastPart = chunk[1] === "data" ? 50 : 19;
    if (Number(chunk[2]) >= 1 && Number(chunk[2]) <= lastPart) return file;
  }
  if (/^StreamingAssets\/aa\/StandaloneWindows64\/[A-Za-z0-9._() -]+\.bundle$/.test(file)) return file;
  return null;
}

function approvedBuckshotFile(raw) {
  const file = raw === "" || raw === undefined ? "index.html" : raw;
  if (!file || file.length > 120 || file.includes("/") || file.includes("\\") ||
      !/^[A-Za-z0-9._-]+$/.test(file)) return null;
  if (buckshotFiles.has(file)) return file;
  const part = file.match(/^buckshot-roulette\.(pck|wasm)\.part(\d{1,2})$/);
  if (part) {
    const lastPart = part[1] === "pck" ? 17 : 3;
    if (Number(part[2]) >= 1 && Number(part[2]) <= lastPart) return file;
  }
  return null;
}

function approvedRepoHalloweenFile(raw) {
  const file = safeAssetPath(raw || "");
  if (!file) return null;
  if (file === "split-manifest.json" || file === "Build/1234.loader.js" ||
      file === "Build/1234.framework.js.unityweb") return file;
  const data = file.match(/^Build\/1234\.data\.unityweb\.part(\d{3})$/);
  if (data && Number(data[1]) < 237) return file;
  const wasm = file.match(/^Build\/1234\.wasm\.unityweb\.part(\d{2})$/);
  if (wasm && Number(wasm[1]) < 7) return file;
  if (file.startsWith("StreamingAssets/")) return file;
  return null;
}

function approvedBtd6Asset(raw) {
  const file = safeAssetPath(raw || "");
  if (!file) return null;
  if (!(file.startsWith("Build/") || file.startsWith("StreamingAssets/") ||
    file.startsWith("TemplateData/") || file === "split-loader.js" || file === "manifest.json")) return null;
  return file;
}

function importedAssetUrl(raw) {
  const asset = safeAssetPath(raw || "");
  if (!asset) return null;
  if (importedExactAssets[asset]) return importedExactAssets[asset];
  if (/^pvz\/rom\.nds\.part[1-4]$/.test(asset))
    return "https://cdn.jsdelivr.net/gh/greeniYT/ROM-s@main/pvz/5495%20-%20Plants%20vs.%20Zombies%20(U).nds" + asset.slice("pvz/rom.nds".length);
  const slash = asset.indexOf("/");
  if (slash < 0) return null;
  const category = asset.slice(0, slash), file = asset.slice(slash + 1);
  const root = importedAssetRoots[category];
  if (!root || !file) return null;
  return root + encodePath(file);
}

const pinnedUnitySources = [
  ["tomb-mask/", "https://cdn.jsdelivr.net/gh/bubbls/UGS-Assets@9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/", "https://raw.githubusercontent.com/bubbls/UGS-Assets/9cf433220236bb0471ab3a68ec8fe3e0a2799e36/tomb/"],
  ["snow-rider/", "https://cdn.jsdelivr.net/gh/Vrkids2009/snowrider3d@6b7c2b9167b592528b221428414e63f06c4640b9/", "https://raw.githubusercontent.com/Vrkids2009/snowrider3d/6b7c2b9167b592528b221428414e63f06c4640b9/"]
];

// Zelda plays from this Worker so the launcher, the EmulatorJS runtime and the
// two 32 MB game parts all arrive from one proxied .dev host. The launcher HTML
// is published with the site; fetching it here keeps one copy of the page.
const ZELDA_ROUTE = "/approved-games/zelda-oot/";
const ZELDA_LAUNCHER = "https://seuss-search-app.web.app/games/zelda-oot/index.html";
const ZELDA_RUNTIME = "emu-4.2.3";

async function serveZeldaLauncher(request) {
  const upstream = await fetch(ZELDA_LAUNCHER, {
    cf: { cacheTtl: 120, cacheEverything: true },
    headers: { accept: "text/html" }
  });
  if (!upstream.ok) return textError(502, "The Zelda launcher is unavailable.");
  const html = await upstream.text();
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=120",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff"
    }
  });
}

async function handleApproved(request, env, url) {
  const pathname = url.pathname;

  if (pathname === BEAMNG_PACK_ROUTE.slice(0, -1))
    return Response.redirect(url.origin + BEAMNG_PACK_ROUTE, 308);
  if (pathname.startsWith(BEAMNG_PACK_ROUTE)) return serveBeamngPack(request, url);

  /* ------------------------------------------------------------- statuses --- */
  if (pathname === "/approved-games/cheese/status") {
    const checks = await checkUrls(request, cheeseCheckFiles.map(file => cheeseRoot + file));
    const ok = checks.every(check => check.ok);
    return json({
      ok, source: "SomeRandomFella/portsandrips/CheeseRollingWeb",
      revision: "9546494b3052e8e078fb28df7430ac35f42a8787", checks,
      note: ok ? "Pinned Unity game entry, loader and first data part reachable" : "One or more pinned game files are unavailable"
    }, ok ? 200 : 502);
  }
  for (const [slug, item] of mc18Sources) {
    if (pathname === "/approved-games/" + slug + "/status") {
      try {
        const upstream = await fetch(mc18SourceURL(item), {
          redirect: item.url ? "follow" : "manual", signal: AbortSignal.timeout(20000), headers: { "accept-encoding": "identity", "user-agent": "Mozilla/5.0" }
        });
        const disposition = upstream.headers.get("content-disposition") || "";
        const size = Number(upstream.headers.get("content-length") || 0);
        const ok = upstream.ok && (item.url
          ? (!size || size === item.expectedSize)
          : disposition.toLowerCase().includes(item.filename.toLowerCase()) &&
            (!size || size === item.expectedSize));
        try { await upstream.body?.cancel(); } catch {}
        return json({
          ok, file: item.filename,
          source: item.url ? "pinned GitHub raw file" : "fixed Google Drive file ID",
          message: ok ? "Approved game file reachable" : "Approved game file unavailable or changed"
        }, ok ? 200 : 502);
      } catch {
        return json({ ok: false, message: "The approved game file could not be reached" }, 502);
      }
    }
  }
  if (pathname === gambleRoute + "status") {
    try {
      const probe = await fetch(gambleCdn + "index.html", {
        method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15000)
      });
      try { await probe.body?.cancel(); } catch {}
      if (!probe.ok) return json({ ok: false, note: "Pinned game entry unavailable (HTTP " + probe.status + ")" }, 502);
      return json({ ok: true, source: "pinned GitHub upstream", commit: gambleCommit, parts: 69 });
    } catch {
      return json({ ok: false, note: "The approved game source could not be reached" }, 502);
    }
  }
  if (pathname === buckshotRoute + "status") {
    try {
      const probe = await fetch(buckshotCdn + "index.html", {
        method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15000)
      });
      try { await probe.body?.cancel(); } catch {}
      if (!probe.ok) return json({ ok: false, note: "Pinned game entry unavailable (HTTP " + probe.status + ")" }, 502);
      return json({ ok: true, source: "pinned GitHub upstream", commit: buckshotCommit, parts: 20 });
    } catch {
      return json({ ok: false, note: "The approved game source could not be reached" }, 502);
    }
  }

  /* ---------------------------------------------------------------- games --- */

  if (pathname === "/approved-games/zelda-oot") return Response.redirect(url.origin + ZELDA_ROUTE, 308);
  if (pathname === ZELDA_ROUTE || pathname === ZELDA_ROUTE + "index.html") {
    return serveZeldaLauncher(request);
  }
  if (pathname === ZELDA_ROUTE + "rom.n64.part1" || pathname === ZELDA_ROUTE + "rom.n64.part2") {
    const part = pathname.slice(-1);
    return fetchPinned(request, importedExactAssets["zelda-oot/rom.n64.part" + part], {
      mime: "application/octet-stream", cache: "public, max-age=86400, immutable", timeout: 240000
    });
  }
  if (pathname.startsWith(ZELDA_ROUTE + "emu/")) {
    const file = safeAssetPath(pathname.slice((ZELDA_ROUTE + "emu/").length));
    if (!file) return textError(404, "Not an approved Zelda emulator file");
    return fetchPinned(request, importedAssetRoots[ZELDA_RUNTIME] + encodePath(file), {
      mime: mimeFor(file), cache: "public, max-age=86400, immutable", timeout: 180000
    });
  }

  if (pathname.startsWith("/approved-games/cheese/")) {
    const file = pathname.slice("/approved-games/cheese/".length);
    if (!cheeseAllowedFiles.has(file)) return textError(404, "Not an approved Cheese Rolling file");
    if (file === "index.html") return serveCheeseIndex(request);
    return fetchPinned(request, cheeseRoot + file, {
      mime: file.endsWith(".js") ? "application/javascript; charset=utf-8" :
        file.endsWith(".css") ? "text/css; charset=utf-8" :
        file.endsWith(".webmanifest") ? "application/manifest+json" :
        file.endsWith(".png") ? "image/png" :
        file.endsWith(".ico") ? "image/x-icon" : undefined,
      timeout: 120000
    });
  }

  /* ------------------------------------------------- archived site games --- */

  if (pathname === "/approved-games/happywheels") return Response.redirect(url.origin + HW_ROUTE, 308);
  if (pathname === HW_ROUTE || pathname === HW_ROUTE + "index.html") {
    return serveArchivedHtml(request, HW_PAGE, page => happyWheelsHtml(page, url.origin));
  }
  if (pathname.startsWith(HW_ROUTE)) {
    const raw = pathname.slice(HW_ROUTE.length);
    if (raw === "config.json") return serveHappyWheelsConfig(request);
    if (raw === "intro.js") {
      return fetchPinned(request, HW_INTRO, {
        mime: "application/javascript; charset=utf-8", cache: "public, max-age=86400", timeout: 45000
      });
    }
    if (raw.startsWith("api/")) return serveHappyWheelsApi(request, url);
    if (raw === "game/backend-config.js") return serveHappyWheelsBackendConfig(request, url.origin);
    if (raw.startsWith("game/")) {
      const file = archivedGameFile(raw.slice("game/".length));
      if (!file) return textError(404, "Not an approved Happy Wheels file");
      return fetchPinned(request, HW_ASSET_ROOT + encodePath(file), {
        mime: mimeFor(file), cache: "public, max-age=86400, immutable", timeout: 120000
      });
    }
    return textError(404, "Not an approved Happy Wheels route");
  }

  if (pathname.startsWith(DISPATCH_ROUTE + "lfs/")) {
    const file = archivedGameFile(pathname.slice((DISPATCH_ROUTE + "lfs/").length));
    if (!file) return textError(404, "Not an approved Dispatch asset");
    return fetchPinned(request, DISPATCH_LFS_ROOT + encodePath(file), {
      cache: "public, max-age=86400, immutable", timeout: 180000
    });
  }
  if (pathname === "/approved-games/dispatch") return Response.redirect(url.origin + DISPATCH_ROUTE, 308);
  if (pathname.startsWith(DISPATCH_ROUTE)) {
    const raw = pathname.slice(DISPATCH_ROUTE.length);
    if (raw === "" || raw === "index.html") {
      return serveArchivedHtml(request, archivedGames.dispatch.base + "index.html",
        page => dispatchHtml(page, url.origin));
    }
    const file = archivedGameFile(raw);
    if (!file) return textError(404, "Not an approved Dispatch file");
    return fetchPinned(request, archivedGames.dispatch.base + encodePath(file), {
      mime: mimeFor(file), cache: "public, max-age=86400", timeout: 180000
    });
  }

  if (pathname === "/approved-games/needle") return Response.redirect(url.origin + NEEDLE_ROUTE, 308);
  if (pathname.startsWith(NEEDLE_ROUTE)) {
    const raw = pathname.slice(NEEDLE_ROUTE.length);
    if (raw === "" || raw === "index.html") {
      return serveArchivedHtml(request, archivedGames.needle.base + "index.html", page => page, { isolated: true });
    }
    const file = archivedGameFile(raw);
    if (!file) return textError(404, "Not an approved FindTheNeedle file");
    return fetchPinned(request, archivedGames.needle.base + encodePath(file), {
      mime: mimeFor(file), cache: "public, max-age=86400", timeout: 180000
    });
  }

  for (const [slug, mirror] of Object.entries(unityMirrors)) {
    const prefix = "/approved-games/" + slug + "/";
    if (!pathname.startsWith(prefix)) continue;
    const file = approvedUnityMirrorFile(pathname.slice(prefix.length));
    if (!file) return textError(404, "Not an approved " + slug + " game file");
    // jsDelivr answers a ranged request with an empty 206, so ranges go straight
    // to GitHub raw, which honours them.
    const sources = request.headers.get("Range")
      ? [mirror.raw + encodePath(file)]
      : [mirror.cdn + encodePath(file), mirror.raw + encodePath(file)];
    return fetchPinnedWithFallback(request, sources, {
      mime: mimeFor(file), cache: "public, max-age=86400, immutable", timeout: 180000
    });
  }

  if (pathname === "/approved-games/horizon/parts.json") {
    return fetchPinned(request, horizonRoot + "parts.json", { mime: "application/json; charset=utf-8" });
  }
  if (pathname.startsWith("/approved-games/horizon/fs/res/assets/minecraft/")) {
    const file = pathname.slice("/approved-games/horizon/fs/res/assets/minecraft/".length);
    if (!/^sound[.]tar[.]gz[.]part(0|[1-9]|1[0-7])$/.test(file)) return textError(404, "Not an approved Horizon sound part");
    return fetchPinned(request, horizonRoot + "fs/res/assets/minecraft/" + file, { timeout: 120000 });
  }

  for (const [slug, item] of mc18Sources) {
    if (pathname === "/approved-games/" + slug + "/index.html") return serveMc18Html(request, item);
  }
  if (pathname.startsWith(mc18ForgeRoute)) {
    const tail = pathname.slice(mc18ForgeRoute.length);
    if (!/^[1-4]$/.test(tail)) return textError(404, "Not an approved Forge part");
    return fetchPinned(request, mc18ForgeBase + tail, {
      mime: "text/plain; charset=utf-8", cache: "public, max-age=86400, immutable", timeout: 150000
    });
  }

  if (pathname === "/approved-games/uwu-client/index.html") {
    return streamSequence(request, uwuClientParts, {
      mime: "text/html; charset=utf-8", cache: "public, max-age=300", timeout: 120000
    });
  }

  if (pathname.startsWith(gambleRoute)) {
    const file = approvedGambleFile(pathname.slice(gambleRoute.length));
    if (!file) return textError(404, "Not an approved Gamble With Your Friends file");
    const cache = file === "index.html" ? "public, max-age=300" : "public, max-age=86400, immutable";
    // jsDelivr answers a byte-range request with an empty 206 body, so ranged
    // reads go straight to GitHub raw, which honours ranges correctly.
    const sources = request.headers.get("Range")
      ? [gambleRaw + encodePath(file)]
      : [gambleCdn + encodePath(file), gambleRaw + encodePath(file)];
    return fetchPinnedWithFallback(request, sources, { mime: mimeFor(file), cache, timeout: 120000 });
  }

  if (pathname.startsWith(buckshotRoute)) {
    const file = approvedBuckshotFile(pathname.slice(buckshotRoute.length));
    if (!file) return textError(404, "Not an approved Buckshot Roulette file");
    const cache = file === "index.html" ? "public, max-age=300" : "public, max-age=86400, immutable";
    const sources = request.headers.get("Range")
      ? [buckshotRaw + file]
      : [buckshotCdn + file, buckshotRaw + file];
    return fetchPinnedWithFallback(request, sources, { mime: mimeFor(file), cache, timeout: 180000 });
  }

  if (pathname.startsWith(pvzRoute)) {
    const file = approvedPvzFile(pathname.slice(pvzRoute.length));
    if (!file) return textError(404, "Not an approved PvZ Portable file");
    if (file === "jszip.min.js")
      return fetchPinned(request, pvzJszip, { mime: mimeFor(file), cache: "public, max-age=86400" });
    // jsDelivr answers a byte-range request with an empty 206 body, so ranged
    // reads go straight to GitHub raw, which honours ranges correctly.
    const sources = request.headers.get("Range")
      ? [pvzRaw + encodePath(file)]
      : [pvzCdn + encodePath(file), pvzRaw + encodePath(file)];
    return fetchPinnedWithFallback(request, sources, {
      mime: mimeFor(file), cache: "public, max-age=86400, immutable", timeout: 180000
    });
  }

  /* -------------------------------------------------------------- assets --- */

  if (pathname.startsWith("/approved-assets/balatro/")) {
    const file = pathname.slice("/approved-assets/balatro/".length);
    if (!balatroAssets.has(file)) return textError(404, "Not an approved Balatro file");
    return fetchPinned(request, balatroRoot + file, { mime: mimeFor(file) });
  }

  if (pathname === "/approved-assets/imported/zelda-oot/rom.n64") {
    return streamSequence(request, [
      importedExactAssets["zelda-oot/rom.n64.part1"],
      importedExactAssets["zelda-oot/rom.n64.part2"]
    ], { mime: "application/octet-stream", cache: "public, max-age=3600", timeout: 90000, acceptRanges: false });
  }

  if (pathname.startsWith("/approved-assets/imported/")) {
    const asset = safeAssetPath(pathname.slice("/approved-assets/imported/".length));
    if (!asset) return textError(404, "Not an approved imported asset");
    const target = importedAssetUrl(asset);
    if (!target) return textError(404, "Not an approved imported asset");
    if (asset === "1v1/2.7.json") return serve11Manifest(request, target);
    if (firebaseSdkAssets.has(asset)) return serve11FirebaseSdk(request, target);
    for (const [prefix, primaryBase, fallbackBase] of pinnedUnitySources) {
      if (asset.startsWith(prefix) && Object.hasOwn(importedExactAssets, asset) && target.startsWith(primaryBase)) {
        return fetchPinnedWithFallback(request, [target, fallbackBase + target.slice(primaryBase.length)], {
          mime: mimeFor(asset), timeout: 45000
        });
      }
    }
    return fetchPinned(request, target, { mime: mimeFor(asset), timeout: 45000 });
  }

  if (pathname.startsWith("/approved-assets/repo-halloween/")) {
    const asset = approvedRepoHalloweenFile(pathname.slice("/approved-assets/repo-halloween/".length));
    if (!asset) return textError(404, "Not an approved R.E.P.O. game file");
    return fetchPinnedWithFallback(request, [repoHalloweenCdn + encodePath(asset), repoHalloweenRaw + encodePath(asset)], {
      mime: mimeFor(asset), cache: "public, max-age=86400, immutable", timeout: 120000
    });
  }

  if (pathname.startsWith("/approved-assets/btd6/")) {
    const asset = approvedBtd6Asset(pathname.slice("/approved-assets/btd6/".length));
    if (!asset) return textError(404, "Unapproved Bloons TD 6 file");
    return fetchPinnedWithFallback(request, [btd6Primary + encodePath(asset), btd6Fallback + encodePath(asset)], {
      mime: mimeFor(asset), cache: "public, max-age=86400, immutable", timeout: 120000
    });
  }

  if (pathname.startsWith("/approved-assets/garten/")) {
    const asset = gartenFiles.has(pathname.slice("/approved-assets/garten/".length))
      ? pathname.slice("/approved-assets/garten/".length) : null;
    if (!asset) return textError(404, "Not an approved Garten of Banban asset");
    return fetchPinnedWithFallback(request, [gartenCdn + encodePath(asset), gartenRaw + encodePath(asset)], {
      mime: mimeFor(asset), cache: "public, max-age=86400, immutable", timeout: 120000
    });
  }

  return textError(404, "Not an approved arcade route");
}

// 1v1.LOL's Unity manifest points its own build files straight at the CDN, so
// the game pulled its data and wasm around the Worker. Rewrite them onto this
// route so every file the game needs is served through Cloudflare.
async function serve11Manifest(request, target) {
  let upstream;
  try {
    upstream = await fetch(target, { signal: AbortSignal.timeout(30000) });
  } catch (error) {
    console.warn("1v1 manifest fetch failed", String(error));
    return textError(502, "The 1v1.LOL manifest is unavailable");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The 1v1.LOL manifest is unavailable (" + upstream.status + ")");
  }
  let manifest;
  try {
    manifest = await upstream.json();
  } catch {
    return textError(502, "The 1v1.LOL manifest is not valid JSON");
  }
  // Built against the origin this request arrived on, so the game's files come
  // back through the same host (workers.dev, a custom domain, a local dev port).
  const base = new URL("/approved-assets/imported/1v1/", request.url);
  for (const key of ["dataUrl", "wasmCodeUrl", "wasmFrameworkUrl", "asmCodeUrl", "asmFrameworkUrl"]) {
    const value = manifest[key];
    if (typeof value !== "string" || !value) continue;
    if (!/^https:\/\//.test(value)) continue;
    const file = value.slice(value.lastIndexOf("/") + 1);
    if (!/^[A-Za-z0-9._-]+$/.test(file)) return textError(502, "Unexpected 1v1.LOL build file name");
    manifest[key] = new URL(file, base).href;
  }
  return new Response(request.method === "HEAD" ? null : JSON.stringify(manifest), {
    status: 200,
    headers: corsHeaders(request, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff"
    })
  });
}

/* --------------------------------------------- 1v1.LOL Firebase relay --- */

// The game's Firebase SDK normally calls Google directly for auth tokens and
// Firestore. Its bundles are rewritten (serve11FirebaseSdk) to send those calls
// here instead, so the data and token traffic goes through Cloudflare. Google
// sign-in itself is deliberately left alone: signInWithPopup opens the project's
// firebaseapp.com auth domain, which cannot be proxied without breaking OAuth.
const FIREBASE_ROUTE = "/firebase/1v1/";
const firebaseUpstreams = Object.freeze({
  // identitytoolkit: sign-in/sign-up REST methods (the game's own accounts).
  idt: "https://www.googleapis.com/identitytoolkit/v3/relyingparty/",
  // securetoken: ID-token refresh.
  st: "https://securetoken.googleapis.com/v1/",
  // firestore: the game's live data store.
  fs: "https://firestore.googleapis.com/"
});
const firebaseSdkAssets = new Set(["1v1/1firebase-auth.js", "1v1/1firebase-firestore.js"]);
// Only the endpoints the pinned Firebase auth bundle calls are relayed; this is
// not a general Google proxy, so any other path is refused before a fetch.
const firebaseIdtMethods = new Set([
  "signupNewUser", "verifyPassword", "verifyAssertion", "verifyCustomToken",
  "setAccountInfo", "getAccountInfo", "getProjectConfig", "getOobConfirmationCode",
  "getRecaptchaParam", "resetPassword", "verifyPasswordResetCode", "deleteAccount",
  "sendVerificationCode"
]);
// Firestore builds document paths at load time, so its lock is the game's own
// project and database rather than a fixed endpoint list.
const FIREBASE_FIRESTORE_PREFIX = "v1/projects/justbuild-cdb86/databases/(default)/documents";
const FIREBASE_METHODS = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS";
const FIREBASE_DROP_HEADERS = new Set([
  "host", "connection", "content-length", "accept-encoding", "cookie", "origin", "referer",
  "upgrade-insecure-requests", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"
]);

// The Firebase SDK sends its XHRs with credentials, so the exact origin plus
// allow-credentials is required; a bare wildcard would be rejected.
function firebaseCors(request, response) {
  const origin = request.headers.get("Origin");
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "true");
  // Firestore's WebChannel reads these to learn the session Google assigned; a
  // cross-origin client cannot see them unless they are exposed explicitly.
  headers.set("access-control-expose-headers", "X-HTTP-Session-Id, X-Client-Wire-Protocol");
  headers.set("vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function firebasePreflight(request) {
  // Echo the requested header list back: the SDK sends its own x-goog-* and
  // x-firebase-* headers, and a fixed list would fail preflight as it changes.
  const headers = corsHeaders(request, {
    "access-control-allow-methods": FIREBASE_METHODS,
    "access-control-allow-headers": request.headers.get("access-control-request-headers") || "authorization, content-type, accept",
    "access-control-allow-credentials": "true",
    "access-control-max-age": "600"
  });
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 204, headers });
}

// Firestore keeps a long-lived streaming channel, so the body is passed through
// untouched rather than buffered or parsed.
async function handleFirebaseRelay(request, url) {
  if (request.method === "OPTIONS") return firebasePreflight(request);
  if (!FIREBASE_METHODS.split(", ").includes(request.method)) {
    return firebaseCors(request, textError(405, "Unsupported method for the Firebase route"));
  }
  const tail = url.pathname.slice(FIREBASE_ROUTE.length);
  const slash = tail.indexOf("/");
  const bucket = slash < 0 ? tail : tail.slice(0, slash);
  const rest = slash < 0 ? "" : tail.slice(slash + 1);
  const upstream = firebaseUpstreams[bucket];
  if (!upstream || !approvedFirebaseTarget(bucket, rest, url)) {
    return firebaseCors(request, textError(404, "Not an approved Firebase route"));
  }
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    if (FIREBASE_DROP_HEADERS.has(lower) || lower.startsWith("cf-") || lower.startsWith("x-forwarded-")) continue;
    headers.set(name, value);
  }
  const init = {
    method: request.method,
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(120000)
  };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  let response;
  try {
    response = await fetch(upstream + rest + url.search, init);
  } catch (error) {
    console.warn("firebase relay failed", url.pathname, String(error));
    return firebaseCors(request, textError(502, "The Firebase endpoint could not be reached"));
  }
  const out = new Headers();
  for (const name of ["content-type", "content-disposition", "retry-after", "x-http-session-id", "x-client-wire-protocol"]) {
    const value = response.headers.get(name);
    if (value) out.set(name, value);
  }
  out.set("cache-control", "no-store");
  out.set("x-content-type-options", "nosniff");
  return firebaseCors(request, new Response(request.method === "HEAD" ? null : response.body, {
    status: response.status,
    headers: out
  }));
}

function approvedFirebaseTarget(bucket, rest, url) {
  if (!rest || rest.length > 600) return false;
  if (rest.split("/").some(part => !part || part === "." || part === "..")) return false;
  if (bucket === "idt") return firebaseIdtMethods.has(rest);
  if (bucket === "st") return rest === "token";
  if (bucket !== "fs") return false;
  if (rest === FIREBASE_FIRESTORE_PREFIX ||
      rest.startsWith(FIREBASE_FIRESTORE_PREFIX + "/") ||
      rest.startsWith(FIREBASE_FIRESTORE_PREFIX + ":")) return true;
  // Firestore's live channel names the database in its query string, so that
  // shape is accepted only for the game's own database.
  if (!/^google\.firestore\.v1\.Firestore\/[A-Za-z]+\/(?:[A-Za-z0-9-]+\/)?channel$/.test(rest)) return false;
  const database = url.searchParams.get("database");
  return database === null || database === "projects/justbuild-cdb86/databases/(default)";
}

// The SDK bundles carry the Google hosts in plain strings; point them at this
// origin, taken from the request so a custom domain or a dev port still works.
async function serve11FirebaseSdk(request, target) {
  let upstream;
  try {
    upstream = await fetch(target, { signal: AbortSignal.timeout(45000) });
  } catch (error) {
    console.warn("1v1 firebase sdk fetch failed", String(error));
    return textError(502, "The 1v1.LOL Firebase bundle is unavailable");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The 1v1.LOL Firebase bundle is unavailable (" + upstream.status + ")");
  }
  const origin = new URL(request.url).origin;
  const host = new URL(origin).host;
  const source = (await upstream.text())
    .replaceAll("https://www.googleapis.com/identitytoolkit/v3/relyingparty/", origin + FIREBASE_ROUTE + "idt/")
    .replaceAll("https://securetoken.googleapis.com/v1/token", origin + FIREBASE_ROUTE + "st/token")
    // Firestore builds its URLs as https://<host>/v1/..., so the prefix rides on
    // the host string itself.
    .replaceAll('"firestore.googleapis.com"', JSON.stringify(host + FIREBASE_ROUTE + "fs"));
  return new Response(request.method === "HEAD" ? null : source, {
    status: 200,
    headers: corsHeaders(request, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff"
    })
  });
}

async function serveCheeseIndex(request) {
  let upstream;
  try {
    upstream = await fetch(cheeseRoot + "index.html", { redirect: "manual", signal: AbortSignal.timeout(30000) });
  } catch {
    return textError(502, "The pinned Cheese Rolling entry cannot be loaded through Cloudflare.");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "Approved Cheese Rolling entry unavailable (" + upstream.status + ")");
  }
  const html = await upstream.text();
  if (!/<base\b[^>]*>/i.test(html)) return textError(502, "Pinned Cheese Rolling HTML has no expected base element");
  // The upstream page opens with a joke alert() and reports Unity failures with
  // alert(). In a sandboxed arcade frame modals are dropped without "allow-modals",
  // so failures were silent, and at top level the modal blocks the loader script
  // before it fetches anything. Send both to a visible notice bar instead.
  const notice = '<script>window.__cheeseNotice=function(message){try{console.warn("[Cheese Rolling]",message);' +
    'var box=document.getElementById("cheeseNotice");if(!box){box=document.createElement("div");box.id="cheeseNotice";' +
    'box.setAttribute("role","status");box.style.cssText="position:fixed;left:0;right:0;bottom:0;z-index:9;padding:10px 14px;' +
    'background:#141b24;border-top:1px solid #2c3b4d;color:#e6f6ff;font:13px/1.4 system-ui,sans-serif";' +
    'document.body.appendChild(box);}box.textContent=String(message);}catch(error){}};<\/script>';
  let served = html
    .replace(/<base\b[^>]*>/i, '<base href="/approved-games/cheese/">')
    .replace(/\balert\s*\(/g, "__cheeseNotice(");
  served = /<head\b[^>]*>/i.test(served)
    ? served.replace(/<head\b[^>]*>/i, match => match + notice)
    : notice + served;
  return new Response(served, {
    status: 200,
    headers: corsHeaders(request, {
      "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff"
    })
  });
}

async function serveMc18Html(request, item) {
  const headers = new Headers({ "accept-encoding": "identity", "user-agent": "Mozilla/5.0" });
  let upstream;
  try {
    upstream = await fetch(mc18SourceURL(item), { redirect: item.url ? "follow" : "manual", signal: AbortSignal.timeout(150000), headers });
  } catch (error) {
    console.warn("Minecraft game fetch failed", item.filename, String(error));
    return textError(502, "Minecraft game source is temporarily unavailable");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "Approved game file is unavailable (" + upstream.status + ")");
  }
  const size = Number(upstream.headers.get("content-length") || 0);
  if (item.url) {
    if (size && size !== item.expectedSize) {
      try { await upstream.body?.cancel(); } catch {}
      return textError(502, "The pinned game file changed size and was not served.");
    }
  } else {
    const disposition = upstream.headers.get("content-disposition") || "";
    // Google may return an HTML login or quota notice with status 200.
    if (!disposition.toLowerCase().includes(item.filename.toLowerCase()) ||
        (size && size !== item.expectedSize)) {
      try { await upstream.body?.cancel(); } catch {}
      return textError(502, "The approved Google Drive game file is unavailable or changed. Check its public sharing and version.");
    }
  }
  const out = corsHeaders(request, {
    "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff"
  });
  if (request.method === "HEAD") {
    try { await upstream.body?.cancel(); } catch {}
    return new Response(null, { status: 200, headers: out });
  }
  if (item.id === "17mqNnsALl6ZvDVOtarz4EuP5pS8E4-R9") {
    const html = await upstream.text();
    if (html.length > 10000) return textError(502, "The mod launcher changed format");
    let modified = html;
    for (let i = 1; i <= 4; i++) {
      const source = "https://cdn.jsdelivr.net/gh/shayderrr/eaglercraft@main/PineTools.com_files/cleaglerforge.html.part" + i;
      if (!modified.includes(source)) return textError(502, "Expected Forge launcher asset is missing");
      modified = modified.replaceAll(source, mc18ForgeRoute + i);
    }
    return new Response(modified, { status: 200, headers: out });
  }
  return new Response(upstream.body, { status: 200, headers: out });
}

/* ------------------------------------------------- legacy Minecraft site --- */

// The MCTM legacy-console Minecraft launcher only exists on a Cloudflare-hosted
// Pages site that sends X-Frame-Options: DENY plus frame-ancestors 'none', so
// neither an iframe nor the Wisp relay (Cloudflare refuses sockets to its own
// addresses) can open it. Serve that one site from this origin instead: the
// page keeps its own absolute paths, so paths are passed through unchanged and
// only the framing and CSP headers are dropped.
const LEGACY_ORIGIN = "https://mclegacy.pages.dev";
const LEGACY_TIMEOUT_MS = 120000;
// Body metadata only. content-length and content-encoding are left out because
// the runtime decompresses the upstream body before it reaches us.
const LEGACY_HEADERS = ["content-type", "etag", "last-modified", "cache-control", "content-range", "accept-ranges", "content-disposition"];

async function handleLegacyMirror(request, url) {
  if (request.method === "OPTIONS") return preflight(request);
  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
    return textError(405, "Only GET, HEAD and POST are supported here");
  }
  // The launcher and game pages bounce first-time visitors to the author's
  // long animated letter before they will render. The arcade opens the
  // launcher directly, so mark the letter as read instead of redirecting.
  if (/^\/r\/[0-9a-f]+\/letter-gate\.js$/.test(url.pathname)) {
    return new Response('try{localStorage.setItem("webcraft.letter.v1","seen")}catch(e){}', {
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=300",
        "access-control-allow-origin": "*"
      }
    });
  }
  const target = LEGACY_ORIGIN + url.pathname + url.search;
  const headers = new Headers();
  const range = request.headers.get("Range");
  if (range && RANGE.test(range)) headers.set("Range", range);
  for (const name of ["Content-Type", "Accept"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let upstream;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === "POST" ? request.body : undefined,
      redirect: "follow",
      signal: AbortSignal.timeout(LEGACY_TIMEOUT_MS)
    });
  } catch (error) {
    console.warn("legacy mirror failed", url.pathname, String(error));
    return textError(502, "The legacy Minecraft site could not be reached");
  }
  const out = new Headers();
  for (const name of LEGACY_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const isHtml = (out.get("content-type") || "").includes("text/html");
  // Launcher pages change between releases; the game's own files are named by
  // content hash, so they can be cached hard.
  out.set("cache-control", isHtml ? "no-store" : "public, max-age=86400");
  out.set("access-control-allow-origin", "*");
  out.set("x-robots-tag", "noindex");
  // The game is a threaded Unity build: it transfers SharedArrayBuffer to its
  // workers, which the browser only allows on a cross-origin isolated page.
  // GitHub Pages cannot send these headers, this origin can. Isolation is
  // decided by the document, so only pages carry them.
  if (isHtml) {
    out.set("cross-origin-opener-policy", "same-origin");
    out.set("cross-origin-embedder-policy", "require-corp");
    if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
    // The Pages host appends its own analytics beacon after the page; the
    // mirrored launcher must not talk to static.cloudflareinsights.com.
    let page;
    try {
      page = await upstream.text();
    } catch (error) {
      console.warn("legacy mirror read failed", url.pathname, String(error));
      return textError(502, "The legacy Minecraft site returned an unreadable page");
    }
    page = page
      .replaceAll("<!-- Cloudflare Pages Analytics -->", "")
      .replace(/<script[^>]*static\.cloudflareinsights\.com[^>]*><\/script>/gi, "");
    return new Response(page, { status: upstream.status, headers: out });
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: out
  });
}

/* ------------------------------------------- mirrored GitHub Pages games --- */

// Three GitHub Pages games load their own directory trees with relative URLs,
// and two of them also pull from a fixed asset host. Serving all of it from
// this origin keeps every request inside the Worker instead of the browser
// talking to nawsif.github.io, jsDelivr, media.githubusercontent.com or the
// game's own Workers backend directly.
const NW_SITE = "https://nawsif.github.io";
const HW_PAGE = NW_SITE + "/html/happywheels";
const HW_ASSET_COMMIT = "80b52b89d6e2739e79378ef2512cd86e2ef79c7c";
const HW_ASSET_ROOT = "https://cdn.jsdelivr.net/gh/nawsif/host@" + HW_ASSET_COMMIT + "/HappyWheels/";
const HW_INTRO = "https://tinklehost.github.io/intro.js";
const HW_API_ORIGIN = "https://happy-wheels-api.nawsifsspammail.workers.dev";
const DISPATCH_LFS_ROOT = "https://media.githubusercontent.com/media/Nawsif/hctapsid/main/";
const HW_ROUTE = "/approved-games/happywheels/";
const DISPATCH_ROUTE = "/approved-games/dispatch/";
const NEEDLE_ROUTE = "/approved-games/needle/";
const archivedGames = Object.freeze({
  dispatch: { base: NW_SITE + "/hctapsid/" },
  needle: { base: NW_SITE + "/FindTheNeedle/" }
});

// A page may use any path inside its own published directory, but nothing else:
// the shared asset-path check rejects traversal, empty segments and odd bytes.
function archivedGameFile(raw) {
  return safeAssetPath(raw || "");
}

async function serveArchivedHtml(request, upstreamUrl, rewrite, options = {}) {
  let upstream;
  try {
    upstream = await fetch(upstreamUrl, { redirect: "follow", signal: AbortSignal.timeout(45000) });
  } catch (error) {
    console.warn("archived page failed", upstreamUrl, String(error));
    return textError(502, "The approved game page could not be reached");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The approved game page is unavailable (" + upstream.status + ")");
  }
  const page = rewrite(await upstream.text());
  const headers = corsHeaders(request, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  // A threaded Godot page only becomes cross-origin isolated when the document
  // itself carries these; an iframe inherits its parent's cluster instead.
  if (options.isolated) {
    headers.set("cross-origin-opener-policy", "same-origin");
    headers.set("cross-origin-embedder-policy", "require-corp");
  }
  return new Response(request.method === "HEAD" ? null : page, {
    status: 200,
    headers
  });
}

// Happy Wheels ships its own CSP, a jsDelivr base and a Google Fonts stylesheet.
// Point the base at the relayed asset route, drop the font hosts, route the
// intro script through the Worker and allow only this origin in the policy.
function happyWheelsHtml(html, origin) {
  // The port reads one small config file from the publisher's site before it
  // finishes booting. Send that request to the relayed copy instead so the page
  // never leaves this origin.
  const configBridge = '<script>(function(){' +
    'var from="https://totaljerkface.com/hw-steam/config.json",' +
    'to=location.origin+"' + HW_ROUTE + 'config.json",native=window.fetch;' +
    'if(typeof native!="function")return;' +
    'window.fetch=function(input,init){try{var url=typeof input==="string"?input:(input&&input.url)||"";' +
    'if(url.indexOf(from)===0)input=to+(url.indexOf("?")>=0?url.slice(url.indexOf("?")):"");}catch(e){}' +
    'return native.call(this,input,init);};})();<\/script>';
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\' data: blob:; ' +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self' data:; connect-src 'self' data: blob:; media-src 'self' data: blob:; " +
    "img-src 'self' data: blob:; object-src 'none'\">";
  return html
    .replace(/<base\b[^>]*>/i, '<base href="' + origin + HW_ROUTE + 'game/">')
    .replace(/<link\b[^>]*fonts\.(?:googleapis|gstatic)[^>]*>/gi, "")
    .replace(/<link\b[^>]*rel="preconnect"[^>]*>/gi, "")
    .replaceAll(HW_INTRO, origin + HW_ROUTE + "intro.js")
    .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i, csp)
    .replace(/<head\b[^>]*>/i, match => match + configBridge);
}

const HW_CONFIG_ORIGIN = "https://totaljerkface.com/hw-steam/config.json";

async function serveHappyWheelsConfig(request) {
  return fetchPinned(request, HW_CONFIG_ORIGIN, {
    mime: "application/json; charset=utf-8", cache: "public, max-age=300", timeout: 30000
  });
}

// Dispatch rewrites its own Git LFS paths to a hard-coded media host; send that
// prefix to the relayed route instead.
function dispatchHtml(html, origin) {
  const page = html.replaceAll(DISPATCH_LFS_ROOT, origin + DISPATCH_ROUTE + "lfs/");
  // The port is built with JSPI. Without it the engine throws while wiring its
  // wasm imports and the page would sit on "Loading…" with no explanation.
  const notice = '<script>(function(){' +
    'if(typeof WebAssembly.Suspending==="function"&&typeof WebAssembly.promising==="function")return;' +
    'var status=document.getElementById("status");if(!status)return;' +
    'status.textContent="Dispatch needs WebAssembly JSPI, which this browser does not offer. ' +
    'Enable chrome://flags/#enable-experimental-webassembly-features, restart the browser, then reload.";' +
    '})();<\/script>';
  return page.replace(/<\/body>/i, notice + "</body>");
}

// The game's backend is a Cloudflare Workers host the relay cannot open sockets
// to, so the config script is rewritten to call the API through this Worker.
async function serveHappyWheelsBackendConfig(request, origin) {
  let upstream;
  try {
    upstream = await fetch(HW_ASSET_ROOT + "backend-config.js", { signal: AbortSignal.timeout(30000) });
  } catch {
    return textError(502, "The Happy Wheels config script could not be reached");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The Happy Wheels config script is unavailable (" + upstream.status + ")");
  }
  const source = (await upstream.text()).replaceAll(HW_API_ORIGIN, origin + HW_ROUTE + "api");
  return new Response(request.method === "HEAD" ? null : source, {
    status: 200,
    headers: corsHeaders(request, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff"
    })
  });
}

async function serveHappyWheelsApi(request, url) {
  if (request.method === "OPTIONS") return preflight(request);
  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
    return textError(405, "Unsupported method for the Happy Wheels backend");
  }
  const tail = archivedGameFile(url.pathname.slice((HW_ROUTE + "api/").length));
  if (!tail) return textError(404, "Not an approved Happy Wheels backend path");
  const headers = new Headers({ "accept-encoding": "identity" });
  for (const name of ["content-type", "accept"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init = { method: request.method, headers, redirect: "follow", signal: AbortSignal.timeout(30000) };
  if (request.method === "POST") init.body = request.body;
  let upstream;
  try {
    upstream = await fetch(HW_API_ORIGIN + "/" + encodePath(tail) + url.search, init);
  } catch (error) {
    console.warn("happy wheels api failed", tail, String(error));
    return textError(502, "The Happy Wheels backend could not be reached");
  }
  const out = corsHeaders(request, {
    "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: out
  });
}

// Browsers check frame-ancestors against every ancestor in the chain, not just
// the parent document. A movie mirror is therefore framed by its Surge page,
// which is itself framed by the GitHub Pages arcade, so both origins are named.
// Loopback hosts keep local previews of the arcade working; a top-level visit to
// the route is not a framed navigation and never consults this directive.
const MOVIE_FRAME_ANCESTORS = "frame-ancestors 'self' https://seuss-movies.surge.sh " + PAGES_ORIGIN + " http://127.0.0.1:* http://localhost:*";

/* ---------------------------------------------- Projection Studios mirror --- */

// The movie site lives on another workers.dev host. Cloudflare will not let the
// Wisp relay open TCP sockets to its own addresses, so the movie page could only
// be framed straight from that host. This mirrors it instead: the shell, its
// scripts, its /api calls and its chat socket all come back through this origin.
const MOVIE_ROUTE = "/movies/projection/";
const MOVIE_ROOT = "/movies/projection";
const MOVIE_ORIGIN = "https://projection-studios.dogeeats531.workers.dev";
const MOVIE_FORWARD_HEADERS = ["accept", "accept-language", "authorization", "content-type", "range", "x-token", "x-session"];
const MOVIE_COPY_HEADERS = ["content-type", "etag", "last-modified", "cache-control", "content-range", "accept-ranges", "content-disposition"];

// The page hardcodes root-absolute paths (API='/api', new URL('/ws', …)) because
// it normally owns its whole host. Rewrite them onto the mirror prefix so the
// browser keeps every request on this origin.
function movieRewrite(source) {
  return source
    .replaceAll(MOVIE_ORIGIN + "/", MOVIE_ROUTE)
    .replaceAll('"' + MOVIE_ORIGIN, '"' + MOVIE_ROOT)
    .replaceAll('"' + "/api", '"' + MOVIE_ROUTE + "api")
    .replaceAll("'" + "/api", "'" + MOVIE_ROUTE + "api")
    .replaceAll('"' + "/ws", '"' + MOVIE_ROUTE + "ws")
    .replaceAll("'" + "/ws'", "'" + MOVIE_ROUTE + "ws'")
    .replaceAll('"' + "/vendor/", '"' + MOVIE_ROUTE + "vendor/")
    .replaceAll("'" + "/vendor/", "'" + MOVIE_ROUTE + "vendor/")
    .replaceAll('"' + "/degloved-games.json", '"' + MOVIE_ROUTE + "degloved-games.json")
    .replaceAll("'" + "/degloved-games.json", "'" + MOVIE_ROUTE + "degloved-games.json")
    // The catalogue also loads sidebar scripts, its own stylesheet and its
    // game-art thumbnails by root-absolute path, and frames proxied games
    // through /proxy/, so those move under the mirror too. The lookaheads keep
    // a value that is already mirrored from being prefixed a second time.
    .replaceAll("'/proxy/", "'" + MOVIE_ROUTE + "proxy/")
    .replaceAll('"' + "/proxy/", '"' + MOVIE_ROUTE + "proxy/")
    .replace(/(src|href)="\/(?!\/)(?!movies\/projection\/)/g, ('$1="' + MOVIE_ROUTE))
    .replace(/(["'])\/(?!movies\/projection\/)([A-Za-z0-9][A-Za-z0-9._/-]*\.(?:js|css|html|json|jpg|jpeg|png|webp|svg|gif|woff2?|otf|ttf|mp4|webm))\1/g,
      (match, quote, path) => quote + MOVIE_ROUTE + path + quote);
}

async function serveMovieApp(request, url) {
  if (request.method === "OPTIONS") return preflight(request);
  const rest = url.pathname.slice(MOVIE_ROOT.length) || "/";
  const target = MOVIE_ORIGIN + (rest.startsWith("/") ? rest : "/" + rest) + url.search;
  const headers = new Headers();
  for (const name of MOVIE_FORWARD_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init = {
    method: request.method,
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(60000)
  };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    console.warn("movie mirror failed", url.pathname, String(error));
    return textError(502, "Projection Studios could not be reached");
  }
  const out = new Headers();
  for (const name of MOVIE_COPY_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const type = (out.get("content-type") || "").toLowerCase();
  // Only documents and code are rewritten. API JSON carries the catalogue's own
  // data (TMDB poster paths that the page joins onto image.tmdb.org), so a
  // prefix must never be injected into it.
  const textual = type.includes("text/html") || type.includes("text/css") || type.includes("javascript");
  // Pages, catalogue API replies and the socket carry the app's live state, so
  // neither the edge nor the browser may hold on to them.
  const live = type.includes("text/html") || rest.startsWith("/api/") || rest.startsWith("/ws");
  out.set("cache-control", live || !upstream.ok ? "no-store" : "public, max-age=3600");
  out.set("x-content-type-options", "nosniff");
  // Projection sends no policy of its own, so this mirror supplies only the one
  // directive that keeps its authenticated catalogue from being framed by a
  // stranger; every other resource keeps its current permissions.
  if (type.includes("text/html")) out.set("content-security-policy", MOVIE_FRAME_ANCESTORS);
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  if (!textual) return new Response(upstream.body, { status: upstream.status, headers: out });
  let source;
  try {
    source = await upstream.text();
  } catch (error) {
    console.warn("movie mirror read failed", url.pathname, String(error));
    return textError(502, "Projection Studios returned an unreadable page");
  }
  return new Response(movieRewrite(source), { status: upstream.status, headers: out });
}

// The catalogue keeps watch-party and chat state on a socket at /ws, so the
// mirror has to carry it across as well.
async function serveMovieSocket(request) {
  if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
    return textError(426, "Expected a websocket upgrade");
  }
  const url = new URL(request.url);
  let upstream;
  try {
    upstream = await fetch(MOVIE_ORIGIN + "/ws" + url.search, { headers: { Upgrade: "websocket" } });
  } catch (error) {
    console.warn("movie socket failed", String(error));
    return textError(502, "The movie chat socket could not be reached");
  }
  const peer = upstream.webSocket;
  if (!peer) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The movie chat socket was refused (" + upstream.status + ")");
  }
  const pair = new WebSocketPair();
  const client = pair[0], server = pair[1];
  server.accept();
  peer.accept();
  const shutdown = () => {
    try { server.close(); } catch {}
    try { peer.close(); } catch {}
  };
  server.addEventListener("message", event => { try { peer.send(event.data); } catch (error) { console.warn("movie socket write failed", String(error)); shutdown(); } });
  peer.addEventListener("message", event => { try { server.send(event.data); } catch (error) { console.warn("movie socket read failed", String(error)); shutdown(); } });
  server.addEventListener("close", shutdown);
  peer.addEventListener("close", shutdown);
  server.addEventListener("error", shutdown);
  peer.addEventListener("error", shutdown);
  return new Response(null, { status: 101, webSocket: client });
}

/* -------------------------------------------------------- Toby Web mirror --- */

// The Toby Web hub is a Cloudflare-hosted single page whose files are all
// relative, so the relay's sockets cannot reach it and it was framed straight
// from its own host. Mirroring it moves the page, every file and its API onto
// this origin; relative paths then resolve under the mirror by themselves.
const TOBY_ROOT = "/approved-games/toby";
const TOBY_ROUTE = TOBY_ROOT + "/";
const TOBY_API_ROUTE = TOBY_ROUTE + "themes-api/";
const TOBY_ORIGIN = "https://toby.booksforschool.online";
const TOBY_API_ORIGIN = "https://themes-api.booksforschool.online";
const TOBY_FORWARD_HEADERS = ["accept", "accept-language", "authorization", "content-type", "range"];
const TOBY_COPY_HEADERS = ["content-type", "etag", "last-modified", "cache-control", "content-range", "accept-ranges", "content-disposition"];

function tobyRewrite(source) {
  return source
    .replaceAll(TOBY_ORIGIN + "/", TOBY_ROUTE)
    .replaceAll('"' + TOBY_ORIGIN, '"' + TOBY_ROOT)
    .replaceAll(TOBY_API_ORIGIN, TOBY_API_ROUTE.slice(0, -1))
    // Nothing on the mirrored page should talk to a third-party host, so the
    // analytics loader is swapped for an empty file: their snippet defines its
    // own gtag stub, so the page behaves the same without the beacon.
    .replaceAll("https://www.googletagmanager.com/gtag/js", TOBY_ROUTE + "__gtm.js");
}

async function serveToby(request, url) {
  if (request.method === "OPTIONS") return preflight(request);
  const rest = url.pathname.slice(TOBY_ROOT.length) || "/";
  if (rest === "/__gtm.js") {
    return new Response("/* analytics disabled on the mirrored page */\n", {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=86400" }
    });
  }
  const isApi = rest === "/themes-api" || rest.startsWith("/themes-api/");
  const target = isApi
    ? TOBY_API_ORIGIN + (rest.slice("/themes-api".length) || "/") + url.search
    : TOBY_ORIGIN + (rest.startsWith("/") ? rest : "/" + rest) + url.search;
  const headers = new Headers();
  for (const name of TOBY_FORWARD_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init = { method: request.method, headers, redirect: "follow", signal: AbortSignal.timeout(60000) };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    console.warn("toby mirror failed", url.pathname, String(error));
    return textError(502, "Toby Web could not be reached");
  }
  const out = new Headers();
  for (const name of TOBY_COPY_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const type = (out.get("content-type") || "").toLowerCase();
  const textual = type.includes("text/") || type.includes("javascript") || type.includes("json");
  out.set("cache-control", type.includes("text/html") ? "public, max-age=300" : "public, max-age=14400");
  out.set("x-content-type-options", "nosniff");
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  if (!textual) return new Response(upstream.body, { status: upstream.status, headers: out });
  let source;
  try {
    source = await upstream.text();
  } catch (error) {
    console.warn("toby mirror read failed", url.pathname, String(error));
    return textError(502, "Toby Web returned an unreadable page");
  }
  return new Response(tobyRewrite(source), { status: upstream.status, headers: out });
}

/* ------------------------------------------------------------ 2v2.io mirror --- */

// 2v2.io is a Cloudflare-hosted Unity build; the relay cannot open sockets to
// Cloudflare's own addresses, so the shell, the build files and the SDK are
// served from this origin. Ads are switched off here: the game's SDK gates every
// ad call on window.ENABLE_ADS, and the CSP keeps adinplay, CPMStar, Criteo and
// the rest of their stack from loading at all.
const TWOV2_ROOT = "/approved-games/2v2";
const TWOV2_ROUTE = TWOV2_ROOT + "/";
const TWOV2_ORIGIN = "https://2v2.io";
const TWOV2_FORWARD_HEADERS = ["accept", "accept-language", "content-type", "range"];
const TWOV2_COPY_HEADERS = ["content-type", "etag", "last-modified", "cache-control", "content-range", "accept-ranges", "content-disposition"];
const TWOV2_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  // files.2v2.io is the game's asset CDN; the regional hosts answer its
  // matchmaking API, and ws:/wss: covers the room sockets it opens.
  "connect-src 'self' data: blob: ws: wss: https://2v2.io https://*.2v2.io https://files.2v2.io",
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'"
].join("; ");
// The game's SDK bundles its adinplay/CPMStar/local banner engine, so the CSP only
// stops the network half of it. This silences the engine too: the provider table
// it looks banners up in always reads empty, and any banner element that still
// reaches the page is hidden.
const TWOV2_AD_BLOCK = "<script>(function(){" +
  "try{Object.defineProperty(window,\"ENABLE_ADS\",{configurable:false,get:function(){return false;},set:function(){}});}catch(error){window.ENABLE_ADS=false;}" +
  "window.adsbygoogle=window.adsbygoogle||{loaded:true,push:function(){}};" +
  "window.googletag=window.googletag||{cmd:[],apiReady:true,enableServices:function(){},pubads:function(){return{addEventListener:function(){},refresh:function(){},setTargeting:function(){}};}," +
  "defineSlot:function(){return{addService:function(){return this;}};},display:function(){},destroySlots:function(){}};" +
  "var noProviders=new Proxy({},{get:function(){return undefined;},set:function(){return true;},has:function(){return false;},deleteProperty:function(){return true;}," +
  "ownKeys:function(){return [];},getOwnPropertyDescriptor:function(){return undefined;}});" +
  "try{Object.defineProperty(window,\"videoAdProviders\",{configurable:true,get:function(){return noProviders;},set:function(){}});}" +
  "catch(error){window.videoAdProviders=noProviders;}" +
  "var AD_HINT=/\\/ads\\/|fallzone\\.io|veck\\.io|cpmstar|adinplay/i;" +
  "function sweepBanners(){try{var nodes=document.querySelectorAll(\"img,iframe,a\");" +
  "for(var i=0;i<nodes.length;i++){var node=nodes[i];var url=node.getAttribute(\"src\")||node.getAttribute(\"href\")||\"\";" +
  "if(!AD_HINT.test(url))continue;var slot=node.closest(\"[class*=banner],[id*=banner],[class*=ad-],[id*=ad-]\")||node;" +
  "slot.style.setProperty(\"display\",\"none\",\"important\");}}catch(error){}}" +
  "setInterval(sweepBanners,400);document.addEventListener(\"DOMContentLoaded\",sweepBanners);})();</script>";

// A 1x1 transparent PNG, served wherever the page asks for banner artwork.
const TRANSPARENT_PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="), char => char.charCodeAt(0));

function twoVTwoRewrite(source) {
  return source
    .replaceAll('<base href="/">', `<base href="${TWOV2_ROUTE}">`)
    .replaceAll("window.ENABLE_ADS = true", "window.ENABLE_ADS = false")
    .replaceAll(TWOV2_ORIGIN + "/", TWOV2_ROUTE)
    .replaceAll('"' + TWOV2_ORIGIN + '"', '"' + TWOV2_ROOT + '"')
    .replaceAll('<link rel="preconnect" href="https://www.googletagmanager.com" crossorigin>', "")
    .replaceAll("https://www.googletagmanager.com/ns.html", TWOV2_ROUTE + "__adblock.html")
    .replaceAll("https://www.googletagmanager.com/gtag/js", TWOV2_ROUTE + "__adblock.js")
    .replaceAll("https://www.googletagmanager.com/gtm.js", TWOV2_ROUTE + "__adblock.js")
    .replaceAll("//www.google-analytics.com", TWOV2_ROUTE + "__adblock.js")
    .replace("</head>", TWOV2_AD_BLOCK + "</head>");
}

async function serveTwoVTwo(request, url) {
  if (request.method === "OPTIONS") return preflight(request);
  const rest = url.pathname.slice(TWOV2_ROOT.length) || "/";
  if (rest.startsWith("/ads/")) {
    // The game's own ad adapters and banner artwork live on its host, so the CSP
    // cannot stop them: adapters become empty scripts and art a blank pixel.
    if (rest.endsWith(".js")) {
      return new Response("/* ads are disabled on the mirrored page */\n", {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=86400" }
      });
    }
    return new Response(TRANSPARENT_PIXEL, {
      headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" }
    });
  }
  if (rest === "/__adblock.js" || rest === "/__adblock.html") {
    const script = rest.endsWith(".js");
    return new Response(script ? "/* ads are disabled on the mirrored page */\n" : "<!doctype html><title></title>\n", {
      headers: {
        "content-type": script ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
        "cache-control": "public, max-age=86400",
        "content-security-policy": TWOV2_CSP
      }
    });
  }
  const target = TWOV2_ORIGIN + (rest.startsWith("/") ? rest : "/" + rest) + url.search;
  const headers = new Headers();
  for (const name of TWOV2_FORWARD_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init = { method: request.method, headers, redirect: "follow", signal: AbortSignal.timeout(120000) };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    console.warn("2v2 mirror failed", url.pathname, String(error));
    return textError(502, "2v2.io could not be reached");
  }
  const out = new Headers();
  for (const name of TWOV2_COPY_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const type = (out.get("content-type") || "").toLowerCase();
  // Unity's loader decompresses .br/.unityweb files itself when the response
  // does not arrive already encoded, so those are streamed through untouched
  // instead of being read and rewritten as text.
  const encoded = /[.](br|gz|unityweb|wasm)$/i.test(url.pathname) || !!upstream.headers.get("content-encoding");
  const html = type.includes("text/html") && !encoded;
  const textual = !encoded && (html || type.includes("javascript") || type.includes("text/css"));
  if (encoded) {
    const encoding = upstream.headers.get("content-encoding");
    if (encoding) out.set("content-encoding", encoding);
  }
  out.set("cache-control", html ? "no-cache, must-revalidate" : "public, max-age=86400");
  out.set("x-content-type-options", "nosniff");
  if (html) {
    out.set("content-security-policy", TWOV2_CSP);
    out.set("referrer-policy", "no-referrer");
  }
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  if (!textual) return new Response(upstream.body, { status: upstream.status, headers: out });
  let source;
  try {
    source = await upstream.text();
  } catch (error) {
    console.warn("2v2 mirror read failed", url.pathname, String(error));
    return textError(502, "2v2.io returned an unreadable file");
  }
  return new Response(twoVTwoRewrite(source), { status: upstream.status, headers: out });
}

/* --------------------------------------------------------- site mirrors --- */

// Each mirrored site is served from this origin the same way: the page,
// its own files and its asset hosts are fetched and rewritten by the Worker.
// Each mirror answers with a policy that names the hosts the page needs and
// refuses the ad, consent and page-metric networks by omission.
const SITE_MIRROR_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
// Everything the page sends is forwarded, minus the headers that describe this
// hop. Without content-type and the page's own origin, a server action or a JSON
// call is rejected upstream.
const SITE_MIRROR_SKIP = new Set(["host", "connection", "content-length", "accept-encoding", "origin", "referer", "cf-connecting-ip", "cf-ipcountry", "cf-ray", "cdn-loop", "x-forwarded-for", "x-forwarded-proto", "x-real-ip", "keep-alive", "te", "upgrade", "proxy-connection"]);
const SITE_MIRROR_COPY = ["content-type", "etag", "last-modified", "cache-control", "content-range", "accept-ranges"];

const SITE_MIRRORS = {
  // Movy is a Next.js film and TV catalogue on its own host, with its data and
  // media served by a separate API host. The page, its chunks and its art come
  // back through this origin; the API host, TMDB art and the players it embeds
  // are named in the policy so the catalogue can hydrate, while the ad and
  // consent networks stay refused by omission.
  movy: {
    root: "/movies/movy",
    origin: "https://www.movy.sx",
    entry: "/",
    // The app routes on the client; these paths are what a reload lands on.
    navPaths: ["/movie/", "/tv/", "/watch/", "/genre/", "/trending/", "/anime/"],
    // Its runtime can ask for art by a root-absolute path, outside the route, so
    // those prefixes are claimed and moved back inside it. Chunks are requested
    // at the root too, where the referer names this page.
    aliases: ["/img/", "/icon-"],
    // Its seed and vote APIs answer 403 unless the request carries a movy.sx
    // referer, which a browser on this origin cannot send; both are proxied so
    // this worker can set it.
    hosts: [["https://db.wecollege.net", "/movies/movy/vendor-db"], ["https://api.wecollege.net", "/movies/movy/vendor-api"], ["https://backend.movy.sx", "/movies/movy/vendor-backend"]],
    // The playlists this site hands out are signed for whoever asked for them
    // and its CDN answers 403 to everyone else, so playback is fetched through
    // this route instead of by the browser.
    stream: "/movies/movy/stream",
    policy: [
      "default-src 'self' data: blob:",
      // The app's own code plus the scripts it pulls in: the player's own
      // bootstrap and user API, and the YouTube trailer widget.
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://vidy.st https://*.vidy.st https://www.youtube.com",
      "style-src 'self' 'unsafe-inline'",
      // Art is served through the image proxy and TMDB; some of it comes from
      // the site's own storage bucket.
      "img-src 'self' data: blob: https://wsrv.nl https://image.tmdb.org https://db.wecollege.net",
      "font-src 'self' data:",
      // Playlists and segments are fetched through this route, so the element
      // only ever sees this origin and its own blobs.
      "media-src 'self' blob:",
      // Votes answer on the site's backend, comments on its self-hosted API and
      // the player reports usage to its own users host.
      "connect-src 'self' https://backend.movy.sx https://api.wecollege.net https://vidy.st https://*.vidy.st",
      // The player and the trailer are framed from their own origins.
      "frame-src 'self' blob: https://vidy.st https://*.vidy.st https://www.youtube.com https://www.youtube-nocookie.com",
      "worker-src 'self' blob:",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
      MOVIE_FRAME_ANCESTORS
    ].join("; "),
    ads: /(?:googletagmanager|googlesyndication|doubleclick|google-analytics|cloudflareinsights|adservice|cookieyes|popads|propellerads|onclickads)/i
  },
  // ShuttleTV is a Next.js film and TV catalogue on its own server, but its
  // players live on a.cineflix.st and a2.cineflix.st, which sit behind
  // Cloudflare: the relay's sockets cannot reach those addresses, so the page
  // loaded through Scramjet and then every player script failed. Mirroring the
  // site onto this origin takes the page out of the tunnel; the browser reaches
  // the cineflix hosts, TMDB art and its own API directly.
  shuttle: {
    root: "/movies/shuttle",
    origin: "https://shuttletv.pk",
    entry: "/",
    // The app routes on the client; these are the paths a reload can land on.
    navPaths: ["/movie/", "/tv/", "/person/", "/collection/", "/watch/", "/genre/", "/browse", "/search", "/settings", "/dmca"],
    // Its own art, icons and API calls are built from the origin root.
    // Its own art, icons, API calls and the few files its bundle draws at the
    // origin root are all built from that root, so each is claimed here.
    aliases: ["/icon-", "/manifest.json", "/favicon.ico", "/apple-touch-icon.png", "/api/", "/burger.js", "/tmdb-logo.svg", "/imdb-logo.svg", "/rottentomatoes-logo.svg"],
    hosts: [],
    // Players, artwork and the catalogue's API are third-party services the
    // page talks to from the browser; the ad networks are stripped above.
    policy: [
      "default-src 'self' data: blob: https:",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https:",
      "style-src 'self' 'unsafe-inline' https:",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "media-src 'self' blob: https:",
      "connect-src 'self' https: wss:",
      "frame-src 'self' blob: https:",
      "worker-src 'self' blob:",
      "base-uri 'self'",
      "form-action 'self' https:",
      "object-src 'none'",
      MOVIE_FRAME_ANCESTORS
    ].join("; "),
    ads: /(?:googletagmanager|googlesyndication|doubleclick|google-analytics|cloudflareinsights|adservice|cookieyes|popads|propellerads|onclickads)/i
  },
  // YouShows is a Next.js film and TV catalogue. Its page, its chunks and its own
  // catalogue API come back through this origin; the TMDB art it renders and the
  // players it embeds are named in the policy, while the ad, consent and metric
  // networks stay refused by omission.
  youshows: {
    root: "/movies/youshows",
    origin: "https://youshows.org",
    entry: "/",
    // The app routes on the client; these paths are what a reload lands on.
    navPaths: ["/movie/", "/tv/", "/watch/", "/person/", "/genre/", "/trending/", "/discover/", "/search"],
    aliases: ["/icon-"],
    hosts: [],
    policy: [
      "default-src 'self' data: blob: https:",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https:",
      "style-src 'self' 'unsafe-inline' https:",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "media-src 'self' blob: https:",
      "connect-src 'self' https: wss:",
      "frame-src 'self' blob: https:",
      "worker-src 'self' blob:",
      "base-uri 'self'",
      "form-action 'self' https:",
      "object-src 'none'",
      MOVIE_FRAME_ANCESTORS
    ].join("; "),
    ads: /(?:enjellyclysma|googletagmanager|googlesyndication|doubleclick|google-analytics|cloudflareinsights|adservice|cookieyes|popads|propellerads|onclickads)/i
  }
};

const SITE_MIRROR_LIST = Object.values(SITE_MIRRORS);

function isSiteNavPath(site, pathname) {
  return (site.navPaths || []).some((prefix) => {
    const bare = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    return pathname === bare || pathname.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");
  });
}

function isSiteMirrorPath(site, pathname) {
  return pathname === site.root || pathname.startsWith(site.root + "/");
}

// A mirrored page names its own route in the Referer of every root-level
// request it makes. Reading the referer's path once keeps a route that only
// appears inside a query string, or a page served at the bare route, from being
// mistaken for (or missed as) the page that asked.
function siteFromReferer(request) {
  const raw = request.headers.get("referer");
  if (!raw) return null;
  let pathname;
  try {
    pathname = new URL(raw).pathname;
  } catch {
    return null;
  }
  return SITE_MIRROR_LIST.find((site) => isSiteMirrorPath(site, pathname)) || null;
}

// Route path -> upstream path. The site's asset hosts keep their own prefixes so
// a fetch of the page's code never leaves this origin.
function siteMirrorTarget(site, pathname) {
  if (pathname === site.root || pathname === site.root + "/") return site.origin + site.entry;
  for (const [host, route] of site.hosts) {
    if (pathname.startsWith(route)) return host + pathname.slice(route.length);
  }
  if (pathname.startsWith(site.root + "/")) return site.origin + "/" + pathname.slice(site.root.length + 1);
  return site.origin + site.entry;
}

// The page, its code and its styles are moved inside the route; tags that only
// exist to load ads, consent walls or page metrics are dropped.
function siteMirrorRewrite(source, site, html, script = false) {
  let out = source;
  // A script keeps third-party host URLs absolute: its own code hands them to
  // `new URL`/ofetch, which throw on a bare path, and the injected shim maps
  // each host onto its route when the request is made. A document still needs
  // the rewrite because an attribute cannot be mapped at runtime. The site's
  // own origin is handled the same way for a bundle that sets rawScripts; any
  // other script has its origin paths moved inside the route.
  if (!script) for (const [host, route] of site.hosts) out = out.split(host).join(route);
  if (html || !site.rawScripts) out = out.split(site.origin + "/").join(site.root + "/");
  if (!html) return out;
  out = out.replace(/<script\b[^>]*\bsrc=["'][^"']*["'][^>]*>\s*<\/script>/gi, tag => (site.ads.test(tag) ? "" : tag));
  out = out.replace(/<link\b[^>]*>/gi, tag => (site.ads.test(tag) ? "" : tag));
  // A cold gate fetch redirects to the published file, which is cross-origin
  // to this mirror; COEP only lets that load in CORS mode, and GitHub Pages
  // answers with Access-Control-Allow-Origin: *. The same-origin copy needs
  // no CORS, so the attribute is harmless on the normal path.
  out = out.replace(/<script\b(?![^>]*\bcrossorigin\b)([^>]*\bsrc=["'][^"']*\/gate\.js["'][^>]*)>/gi,
    '<script$1 crossorigin="anonymous">');
  // Cloudflare's bot-detection bootstrap re-injects itself on the parent origin
  // and spins against a challenger that does not exist behind this route. It is
  // inline, so it is matched without crossing a closing tag and dropped.
  out = out.replace(/<script\b[^>]*>(?:(?!<\/script>)[\s\S])*cdn-cgi\/challenge-platform(?:(?!<\/script>)[\s\S])*<\/script>/gi, "");
  // Next.js derives every chunk path from "/_next/", so those tags keep their
  // root-absolute form and the request is routed back by the page's referer.
  out = out.replace(/((?:src|href|content|poster|action)\s*=\s*["'])\/(?!\/|approved-games\/)/gi,
    (match, lead, offset, whole) => {
      const rest = whole.slice(offset + match.length);
      // /_next/ already starts at the origin root, and a value this mirror has
      // already rewritten (a host route such as /movies/movy/vendor-api) must
      // not take the route prefix a second time.
      if (rest.startsWith("_next/") || rest.startsWith(site.root.slice(1) + "/")) return match;
      return lead + site.root + match.slice(lead.length);
    });
  return out.replace(/<\/head>/i, siteMirrorScript(site) + "</head>");
}

// The page builds request paths at runtime, and a path that starts at "/" would
// leave the route and hit this worker's own root. This maps those back inside
// the route before any request leaves the page.
function siteMirrorScript(site) {
  const route = site.root + "/";
  const hosts = JSON.stringify(site.hosts);
  const origin = JSON.stringify(site.origin + "/");
  const stream = site.stream ? JSON.stringify(site.stream) : "null";
  return "<script>(function(){" +
    "var R=" + JSON.stringify(route) + ",M=" + hosts + ",O=" + origin + ",S=" + stream + ";" +
    "function rt(u){if(typeof u!=='string'||!u)return u;" +
    "for(var i=0;i<M.length;i++){if(u.indexOf(M[i][0])===0)return M[i][1]+u.slice(M[i][0].length);}" +
    "if(u.indexOf(O)===0)return R+u.slice(O.length);" +
    // The auth client builds absolute URLs from location.origin, which is this
    // worker: without this they name the root and miss the route entirely.
    "if(u.indexOf(location.origin)===0){var p=u.slice(location.origin.length);" +
    "if(p===R.slice(0,-1)||p.indexOf(R)===0)return u;" +
    "return R.slice(0,-1)+p;}" +
    "if(u.charAt(0)!=='/'||u.charAt(1)==='/')return u;" +
    "if(u===R.slice(0,-1)||u.indexOf(R)===0)return u;" +
    "return R.slice(0,-1)+u;}" +
    "function s(u){if(!S||typeof u!=='string')return u;" +
    "if(u.indexOf(S)===0)return u;" +
    "if(u.indexOf(location.origin+S)===0)return u;" +
    "if(!/^https?:/i.test(u))return u;" +
    "if(!/\\.(m3u8|mp4|vtt|ts|m4s|aac|ac3|key)([?#]|$)/i.test(u))return u;" +
    "return S+'?u='+encodeURIComponent(u);}" +
    "function t(u){return s(rt(u));}" +
    "var f=window.fetch;if(f)window.fetch=function(a,b){try{if(typeof a==='string')a=t(a);" +
    "else if(a&&a.url){var m=t(a.url);if(m!==a.url)a=new Request(m,a);}}catch(e){}return f.call(this,a,b);};" +
    "var x=window.XMLHttpRequest&&XMLHttpRequest.prototype.open;" +
    "if(x)XMLHttpRequest.prototype.open=function(m,u){try{arguments[1]=t(u);}catch(e){}return x.apply(this,arguments);};" +
    "var W=window.WebSocket;if(W){var N=function(u,p){return p===undefined?new W(t(u)):new W(t(u),p);};" +
    "N.prototype=W.prototype;window.WebSocket=N;}" +
    "var B=navigator.sendBeacon;if(B)navigator.sendBeacon=function(u,d){return B.call(navigator,t(u),d);};" +
    // The app navigates on the client; without this its pushState puts the URL
    // back at this worker root, where the next /_next/ chunk request carries a
    // referer no mirror owns and nothing but a 404 comes back.
    "var H=window.history;if(H){var hp=H.pushState,hr=H.replaceState;" +
    "var hw=function(fn){return function(st,ti,u){try{var m=(typeof u==='string')?t(u):(u&&u.href?t(u.href)||u:u);arguments[2]=m;}catch(e){}return fn.apply(this,arguments);};};" +
    "H.pushState=hw(hp);H.replaceState=hw(hr);}" +
    "var V=window.HTMLMediaElement&&Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'src');" +
    "if(V&&V.set)Object.defineProperty(HTMLMediaElement.prototype,'src',{get:V.get,set:function(v){try{arguments[0]=t(v);}catch(e){}return V.set.apply(this,arguments);}});" +
    "})();</script>";
}

// A stream is fetched here, not by the browser: the playlist and every segment
// in it are signed for the address that asked, so each URI in the manifest is
// pointed back at this route and the player never leaves this origin.
function mirrorStreamUrl(site, target) {
  return site.stream + "?u=" + encodeURIComponent(target);
}

function siteMirrorPlaylist(text, base, site) {
  const wrap = (uri) => {
    try {
      return mirrorStreamUrl(site, new URL(uri, base).toString());
    } catch {
      return uri;
    }
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const value = line.trim();
      if (!value) return line;
      if (value.charAt(0) === "#") return line.replace(/URI="([^"]*)"/g, (match, uri) => 'URI="' + wrap(uri) + '"');
      return wrap(value);
    })
    .join("\n");
}

async function serveMirrorStream(request, url, site) {
  const raw = url.searchParams.get("u");
  if (!raw) return textError(400, "A stream address is required");
  let target;
  try {
    target = new URL(raw);
  } catch {
    return textError(400, "That stream address is malformed");
  }
  if (target.protocol !== "https:") return textError(400, "Only https streams are proxied");
  if (isPrivateHost(target.hostname)) return textError(403, "That stream host is not available");
  if (target.origin === url.origin) return textError(400, "That address is this origin");
  const headers = new Headers();
  headers.set("user-agent", SITE_MIRROR_UA);
  headers.set("accept", "*/*");
  headers.set("accept-language", "en-US,en;q=0.9");
  headers.set("referer", site.origin + "/");
  headers.set("origin", site.origin);
  const range = request.headers.get("range");
  if (range) headers.set("range", range);
  let upstream;
  try {
    upstream = await fetch(target.toString(), { headers, redirect: "follow", signal: AbortSignal.timeout(60000) });
  } catch (error) {
    console.warn("mirror stream failed", site.root, target.host, String(error));
    return textError(502, "That stream could not be reached");
  }
  const out = new Headers();
  out.set("cache-control", "no-store");
  out.set("x-content-type-options", "nosniff");
  const type = (upstream.headers.get("content-type") || "").toLowerCase();
  if (type) out.set("content-type", type);
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  // An error (a refused or expired signature, say) is not a playlist, even
  // when the address ended in .m3u8; rewriting its HTML would hand the player
  // a fake manifest instead of the upstream's own failure.
  if (!upstream.ok) {
    for (const name of ["content-range", "accept-ranges", "content-length"]) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }
  if (type.includes("mpegurl") || /\.m3u8$/i.test(target.pathname)) {
    let text;
    try {
      text = await upstream.text();
    } catch (error) {
      return textError(502, "That playlist could not be read");
    }
    out.set("content-type", "application/vnd.apple.mpegurl");
    return new Response(siteMirrorPlaylist(text, target.toString(), site), { status: upstream.status, headers: out });
  }
  for (const name of ["content-range", "accept-ranges", "content-length"]) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

async function serveSiteMirror(request, url, site) {
  if (request.method === "OPTIONS") return preflight(request);
  if (site.stream && url.pathname === site.stream) return serveMirrorStream(request, url, site);
  const target = siteMirrorTarget(site, url.pathname) + url.search;
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!SITE_MIRROR_SKIP.has(name)) headers.set(name, value);
  }
  // Some edges refuse a request without a browser user agent.
  headers.set("user-agent", SITE_MIRROR_UA);
  // A compressed body is passed through untouched, and this page has to be
  // rewritten (route shim, CSP, ad tags), so ask the upstream for plain text.
  headers.set("accept-encoding", "identity");
  // Same-origin checks upstream must see the site's own origin, not this route.
  headers.set("origin", site.origin);
  const mirrorTarget = siteMirrorTarget(site, url.pathname);
  // A host route returns an absolute upstream URL; a referer built from it would
  // be malformed, so those requests name the site root instead (which is what
  // its API checks for).
  headers.set("referer", /^https?:/.test(mirrorTarget) ? site.origin + "/" : site.origin + mirrorTarget);
  if (!headers.has("accept")) headers.set("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
  if (!headers.has("accept-language")) headers.set("accept-language", "en-US,en;q=0.9");
  const init = { method: request.method, headers, redirect: "follow", signal: AbortSignal.timeout(45000) };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    console.warn("site mirror failed", site.root, url.pathname, String(error));
    return textError(502, "This site could not be reached");
  }
  const out = new Headers();
  for (const name of SITE_MIRROR_COPY) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const type = (out.get("content-type") || "").toLowerCase();
  const encoding = upstream.headers.get("content-encoding");
  const encoded = !!encoding;
  const html = !encoded && type.includes("text/html");
  const textual = !encoded && (html || type.includes("javascript") || type.includes("text/css"));
  if (encoded) out.set("content-encoding", encoding);
  out.set("cache-control", html ? "no-cache, must-revalidate" : "public, max-age=3600");
  out.set("x-content-type-options", "nosniff");
  if (html) {
    out.set("content-security-policy", site.policy);
    // A page asks for its own chunks at this origin's root, so the referer has
    // to carry the route path; same-origin does that and still sends no referer
    // to the ad, art and player hosts the page also talks to.
    out.set("referrer-policy", "same-origin");
    // The body is rewritten per deploy (the injected shim changes), so a 304
    // from the upstream ETag would hand the browser its old copy back.
    out.delete("etag");
    out.delete("last-modified");
  }
  // A game that needs SharedArrayBuffer is opened top-level, where these
  // headers make it cross-origin isolated; an iframe cannot inherit that.
  if (html && site.isolation) {
    out.set("cross-origin-opener-policy", "same-origin");
    out.set("cross-origin-embedder-policy", "require-corp");
  }
  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers: out });
  if (!textual) return new Response(upstream.body, { status: upstream.status, headers: out });
  let source;
  try {
    source = await upstream.text();
  } catch (error) {
    console.warn("site mirror read failed", site.root, url.pathname, String(error));
    return textError(502, "This site returned an unreadable file");
  }
  return new Response(siteMirrorRewrite(source, site, html, type.includes("javascript")), { status: upstream.status, headers: out });
}

// The built game pages load the front door with a relative path. Served through
// a mirror route, that path resolves to this origin's root, so the published
// gate is fetched server-side and answered here. The short TTL lets a password
// change reach a warm isolate; a failed refresh keeps the copy already in hand,
// and a cold failure redirects to the published file instead of leaving the
// blocking script tag to blank the page.
const GATE_TTL_MS = 60_000;
let gateAsset = null; // { source, at }
async function serveGateAsset(request) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return textError(405, "Only GET and HEAD are supported here");
  if (!gateAsset || Date.now() - gateAsset.at > GATE_TTL_MS) {
    try {
      const upstream = await fetch(PAGES_SITE + "/gate.js", {
        cf: { cacheTtl: 60 },
        signal: AbortSignal.timeout(5000)
      });
      if (!upstream.ok) throw new Error("HTTP " + upstream.status);
      const source = await upstream.text();
      // A login page or a 404 body would leave every mirrored game locked.
      if (!source.includes("PASSWORD_HASH")) throw new Error("unexpected gate source");
      gateAsset = { source, at: Date.now() };
    } catch (error) {
      console.warn("gate asset failed", String(error));
      if (!gateAsset) return Response.redirect(PAGES_SITE + "/gate.js", 302);
    }
  }
  return new Response(request.method === "HEAD" ? null : gateAsset.source, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=60",
      "x-content-type-options": "nosniff"
    }
  });
}

/* ------------------------------------------------------ HTTP transport --- */

// Scramjet normally reaches a destination through a Wisp TCP tunnel. Cloudflare
// will not open those sockets to Cloudflare-held sites, which includes all four
// movie services, so the player cannot load them that way. This route carries
// the same request and response over ordinary fetch(): the player posts the
// destination URL, the method and the destination's own headers here, and the
// Worker streams the answer back. Browsers hide Cookie and Set-Cookie on
// fetch(), so both travel in encoded side headers; Scramjet's cookie jar adds
// the request cookie and stores the answer's cookies itself.
const HTTP_TRANSPORT_PATH = "/http";
// A progressive video response can stay open for a whole film; a short timeout
// would cut it in the middle. Metadata requests still fail on their own long
// before this. HLS segments are short and never approach the ceiling.
const HTTP_TRANSPORT_TIMEOUT_MS = 3600000;
const HTTP_TRANSPORT_REDIRECTS = new Set([301, 302, 303, 307, 308]);
const HTTP_TRANSPORT_HEADERS = new Set([
  "host", "connection", "content-length", "accept-encoding", "upgrade",
  "keep-alive", "te", "trailer", "transfer-encoding", "proxy-connection",
  "cf-connecting-ip", "cf-ipcountry", "cf-ray", "cdn-loop",
  "x-forwarded-for", "x-forwarded-proto", "x-real-ip"
]);
// Body metadata only. content-length and content-encoding are left out because
// the runtime decompresses the upstream body before it reaches us.
const HTTP_TRANSPORT_COPY = [
  "content-type", "etag", "last-modified", "cache-control", "content-range",
  "accept-ranges", "content-disposition", "content-language", "expires"
];

function decodeTransportJson(value) {
  if (!value) return null;
  try {
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = standard + "===".slice(0, (4 - standard.length % 4) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

function encodeTransportJson(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function normalizedHostname(hostname) {
  const lower = String(hostname || "").toLowerCase().replace(/\.$/, "");
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

// Hosts whose only purpose is to point a public name at loopback or a LAN
// address. A Worker fetch resolves the name, so the IP checks above cannot see
// what it resolves to; refusing the known aliases closes that gap.
const TRANSPORT_ALIAS_HOSTS = [
  "localhost.localdomain", "localtest.me", "lvh.me", "vcap.me", "traefik.me",
  "lcl.host", "local.gd", "nip.io", "sslip.io", "xip.io"
];

// Only public https destinations. Bare IPs stay refused here even when
// ALLOW_DIRECT_IP is set for the Wisp relay: an HTTP proxy on a Worker must never
// become a probe for loopback, LAN or Cloudflare-internal addresses.
function transportTarget(value) {
  let target;
  try {
    target = new URL(value);
  } catch {
    return null;
  }
  if (target.protocol !== "https:") return null;
  const host = normalizedHostname(target.hostname);
  if (!host || !host.includes(".")) return null;
  if (isIpLiteral(host) || isPrivateHost(host)) return null;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") ||
      TRANSPORT_ALIAS_HOSTS.some(alias => host === alias || host.endsWith("." + alias)))
    return null;
  return target;
}

function socketTarget(value) {
  try {
    const target = new URL(value);
    if (target.protocol === "wss:") target.protocol = "https:";
    return transportTarget(target.href);
  } catch {
    return null;
  }
}

// Scramjet rewrites a referer to the page that made the request, which may be a
// different host from the API or player it is calling. Keep that address; only
// an absent referer, or one that names this arcade or Worker, is replaced.
const TRANSPORT_OWN_HOSTS = new Set([
  normalizedHostname(new URL(PAGES_ORIGIN).hostname),
  normalizedHostname(new URL(SELF_ORIGIN).hostname)
]);
function transportReferer(value, target) {
  const referer = String(value || "").trim();
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol === "https:" &&
          !TRANSPORT_OWN_HOSTS.has(normalizedHostname(parsed.hostname))) return referer;
    } catch {}
  }
  return target.origin + "/";
}

function transportHeaders(source, target) {
  const headers = new Headers();
  for (const entry of Array.isArray(source) ? source : []) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const name = String(entry[0]).toLowerCase();
    if (!name || HTTP_TRANSPORT_HEADERS.has(name) || name.startsWith("sec-") ||
        name.startsWith("proxy-") || name.startsWith("cf-")) continue;
    try { headers.append(name, String(entry[1])); } catch {}
  }
  headers.set("user-agent", SITE_MIRROR_UA);
  headers.set("accept-encoding", "identity");
  headers.set("referer", transportReferer(headers.get("referer"), target));
  return headers;
}

function transportResponse(request, upstream, target) {
  const out = new Headers();
  for (const name of HTTP_TRANSPORT_COPY) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const location = upstream.headers.get("location");
  if (location) {
    try { out.set("location", new URL(location, target).href); }
    catch { out.set("location", location); }
  }
  const cookies = typeof upstream.headers.getSetCookie === "function"
    ? upstream.headers.getSetCookie()
    : (upstream.headers.get("set-cookie") ? [upstream.headers.get("set-cookie")] : []);
  if (cookies.length) out.set("x-seuss-set-cookie", encodeTransportJson(cookies));
  if (!out.has("cache-control")) out.set("cache-control", "no-store");
  out.set("x-content-type-options", "nosniff");
  const origin = request.headers.get("Origin");
  if (origin) {
    out.set("access-control-allow-origin", origin);
    out.set("vary", "Origin");
  }
  out.set("access-control-expose-headers",
    "x-seuss-set-cookie, x-seuss-redirect, x-seuss-redirect-status, location, content-range, accept-ranges, content-type, etag, last-modified, cache-control, content-disposition");
  return out;
}

function httpTransportPreflight(request) {
  const headers = corsHeaders(request, {
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": request.headers.get("access-control-request-headers") ||
      "x-seuss-target, x-seuss-method, x-seuss-headers, content-type",
    "access-control-max-age": "600",
    "cache-control": "no-store"
  });
  return new Response(null, { status: 204, headers });
}

async function handleHttpTransport(request, url) {
  if ((request.headers.get("Upgrade") || "").toLowerCase() === "websocket") {
    return handleHttpTransportSocket(request, url);
  }
  if (request.method !== "POST") {
    return withCors(request, textError(405, "Use POST for a transport request"));
  }
  const target = transportTarget(request.headers.get("x-seuss-target") || "");
  if (!target) return withCors(request, textError(400, "The transport destination is not an allowed https address"));
  if (normalizedHostname(target.hostname) === normalizedHostname(url.hostname))
    return withCors(request, textError(400, "The transport cannot fetch this origin"));
  const method = (request.headers.get("x-seuss-method") || "GET").toUpperCase();
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(method)) {
    return withCors(request, textError(405, "That method is not carried by the transport"));
  }
  const source = decodeTransportJson(request.headers.get("x-seuss-headers"));
  if (source === null) return withCors(request, textError(400, "The transport headers are malformed"));

  const init = {
    method,
    headers: transportHeaders(source, target),
    redirect: "manual",
    signal: AbortSignal.timeout(HTTP_TRANSPORT_TIMEOUT_MS)
  };
  if (method !== "GET" && method !== "HEAD" && request.body) init.body = request.body;

  let upstream;
  try {
    upstream = await fetch(target.href, init);
  } catch (error) {
    console.warn("http transport failed", target.hostname, target.pathname, String(error));
    return withCors(request, textError(502, "The transport could not reach " + target.hostname));
  }
  // A cross-origin fetch() with redirect:"manual" answers with an opaque
  // redirect: status 0 and no headers. Send a redirect through a 200 side
  // channel instead, and let the player's transport turn it back into a real
  // 3xx for Scramjet. Cookies set on the redirect stay attached to this answer.
  if (HTTP_TRANSPORT_REDIRECTS.has(upstream.status)) {
    const location = upstream.headers.get("location");
    if (location) {
      const out = transportResponse(request, upstream, target);
      try { out.set("x-seuss-redirect", new URL(location, target).href); }
      catch { out.set("x-seuss-redirect", location); }
      out.delete("location");
      out.set("x-seuss-redirect-status", String(upstream.status));
      try { await upstream.body?.cancel(); } catch {}
      return new Response(null, { status: 200, headers: out });
    }
  }
  const out = transportResponse(request, upstream, target);
  if (method === "HEAD" || upstream.status === 204 || upstream.status === 304) {
    try { await upstream.body?.cancel(); } catch {}
    return new Response(null, { status: upstream.status, headers: out });
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// A proxied page's WebSocket goes through the same route. The browser WebSocket
// API cannot set a target or a Cookie header, so both arrive in the query and
// this side opens the destination socket with fetch()'s WebSocket upgrade.
async function handleHttpTransportSocket(request, url) {
  const target = socketTarget(url.searchParams.get("u") || "");
  if (!target) return textError(400, "The transport socket destination is not an allowed https address");
  const headers = transportHeaders(decodeTransportJson(url.searchParams.get("h")), target);
  headers.set("upgrade", "websocket");
  headers.set("connection", "Upgrade");
  const protocols = decodeTransportJson(url.searchParams.get("p"));
  if (Array.isArray(protocols) && protocols.length) {
    headers.set("sec-websocket-protocol", protocols.map(String).join(", "));
  }

  let upstream;
  try {
    upstream = await fetch(target.href, { headers, redirect: "manual" });
  } catch (error) {
    console.warn("http transport socket failed", target.hostname, String(error));
    return textError(502, "The transport could not open " + target.hostname);
  }
  const peer = upstream.webSocket;
  if (!peer) {
    try { await upstream.body?.cancel(); } catch {}
    return textError(502, "The destination refused the socket (" + upstream.status + ")");
  }
  const pair = new WebSocketPair();
  const client = pair[0], server = pair[1];
  server.accept();
  peer.accept();
  const shutdown = () => {
    try { server.close(); } catch {}
    try { peer.close(); } catch {}
  };
  server.addEventListener("message", event => { try { peer.send(event.data); } catch { shutdown(); } });
  peer.addEventListener("message", event => { try { server.send(event.data); } catch { shutdown(); } });
  server.addEventListener("close", shutdown);
  peer.addEventListener("close", shutdown);
  server.addEventListener("error", shutdown);
  peer.addEventListener("error", shutdown);
  return new Response(null, { status: 101, webSocket: client });
}

/* ------------------------------------------------------------- entrypoint --- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === "/health") {
      return json({
        ok: true,
        service: "seuss-arcade-relay-cloudflare",
        protocol: "wisp-1",
        transport: "cloudflare:sockets",
        restricted: false,
        relayOriginPolicy: "any-public-host",
        privateRanges: env.ALLOW_PRIVATE_IPS === "1" ? "allowed" : "blocked",
        search: true,
        games: "cloudflare",
        httpTransport: HTTP_TRANSPORT_PATH
      });
    }
    if (pathname === "/speedtest") {
      const bytes = Math.min(Math.max(Number(url.searchParams.get("bytes")) || 1500000, 1000), 8000000);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": "application/octet-stream",
          "cache-control": "no-store",
          "access-control-allow-origin": "*"
        }
      });
    }
    // Scramjet's HTTP transport: a destination the Wisp tunnel cannot reach is
    // fetched here instead. The origin gate is the same one every other browser
    // route uses, and every answer is CORS-enabled for that origin.
    if (pathname === HTTP_TRANSPORT_PATH) {
      // The player is the only client, and a browser fetch or WebSocket always
      // sends Origin. A POST or socket without one can only come from a script
      // that found the URL, so refuse it: this route must never act as an open
      // fetch proxy. A plain GET stays a 405 method probe for the live check.
      if ((request.method === "POST" || request.headers.get("Upgrade")) &&
          !request.headers.get("Origin")) {
        return new Response("The HTTP transport needs an arcade origin\n", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
        });
      }
      const denied = denyOrigin(request, env);
      if (denied) return denied;
      if (request.method === "OPTIONS") return httpTransportPreflight(request);
      try {
        return await handleHttpTransport(request, url);
      } catch (error) {
        console.error("http transport route failed", String(error));
        return withCors(request, textError(502, "The HTTP transport route failed"));
      }
    }
    // A built game page loads the front door with a relative path. Served
    // through a mirror route, that path resolves to this origin's root, so the
    // same gate has to answer here or the mirrored game stays locked.
    if (pathname === "/gate.js") return serveGateAsset(request);
    if (pathname === "/wisp/" || pathname === "/wisp") {
      if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
        return new Response("Expected a websocket upgrade\n", { status: 426 });
      }
      const denied = denyOrigin(request, env);
      if (denied) return denied;
      return env.WISP_RELAY.get(env.WISP_RELAY.idFromName("seuss")).fetch(request);
    }
    if (pathname === "/calls/turn") {
      const denied = denyOrigin(request, env);
      if (denied) return denied;
      if (request.method === "OPTIONS") return preflight(request);
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
      }
      const turnToken = bearerToken(request) || new URL(request.url).searchParams.get("token") || "";
      if (!turnToken) return textError(401, "Sign in to Seuss Calls before requesting relay credentials.");
      // Sessions live in the same Durable Object instance that serves
      // /calls/ws; looking in a different name always reports 401.
      const stub = env.CALLS.get(env.CALLS.idFromName("global"));
      let authorized = false;
      try {
        const check = await stub.fetch("https://calls/session?token=" + encodeURIComponent(turnToken));
        authorized = check.ok && (await check.json()).ok === true;
      } catch {
        authorized = false;
      }
      if (!authorized) return textError(401, "The Seuss Calls session has expired. Reconnect and try again.");
      return turnResponse(request, env);
    }
    if (pathname === "/calls/ws") {
      if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
        return new Response("Expected a websocket upgrade\n", { status: 426 });
      }
      // One room named "global" is the whole feature: global chat plus the
      // voice channel everyone joins.
      const denied = denyOrigin(request, env);
      if (denied) return denied;
      return env.CALLS.get(env.CALLS.idFromName("global")).fetch(request);
    }
    if (pathname.startsWith(FIREBASE_ROUTE)) {
      const denied = denyOrigin(request, env);
      if (denied) return denied;
      try {
        return await handleFirebaseRelay(request, url);
      } catch (error) {
        console.error("firebase route failed", pathname, String(error));
        return withCors(request, textError(502, "The Firebase route failed"));
      }
    }

    // 2v2's Unity build asks for its addressables catalogue at the origin root,
    // which would leave the mirror and hit this worker's fallback instead. Its
    // versioned folder changes with every release, so claim any addressables
    // path the 2v2 mirror actually answers. The legacy Minecraft mirror also
    // lives at this root and keeps every path the 2v2 mirror does not have.
    if ((request.method === "GET" || request.method === "HEAD") && pathname.startsWith("/StreamingAssets/aa")) {
      const mirrored = await serveTwoVTwo(request, new URL(TWOV2_ROOT + pathname + url.search, url.origin));
      if (mirrored.ok) return withCors(request, mirrored);
    }

    // Next.js builds its chunk URLs from the origin root, which several mirrors
    // share. The referer names the page that asked, so the chunk is fetched
    // through that page's route.
    const refererSite = siteFromReferer(request);
    if (pathname.startsWith("/_next/") && refererSite) {
      const aliased = new URL(request.url);
      aliased.pathname = refererSite.root + pathname;
      try {
        return withCors(request, await serveSiteMirror(request, aliased, refererSite));
      } catch (error) {
        console.error("site mirror root chunk failed", refererSite.root, pathname, String(error));
      }
    }

    // A client router rebuilds its links from its own route payload, where the
    // paths are still root-absolute, so a click or a prefetch can leave the
    // mirror and land on this worker's own root. Answer that request from the
    // site the referer names: a document navigation is sent back into the route
    // so the browser loads the real page there, and a router payload (?_rsc=)
    // is served straight from it, which keeps in-page navigation working.
    const insideAMirror = pathname === MOVIE_ROOT || pathname.startsWith(MOVIE_ROUTE) ||
      SITE_MIRROR_LIST.some((site) => pathname === site.root || pathname.startsWith(site.root + "/"));
    // /approved- paths belong to this worker's own games, whichever page asked.
    const arcadeOwned = pathname.startsWith("/approved-");
    if (refererSite && !insideAMirror && !arcadeOwned) {
      const routerPayload = url.searchParams.has("_rsc") || (request.headers.get("rsc") || "") === "1";
      const documentNavigation = (request.headers.get("sec-fetch-mode") || "") === "navigate";
      if (routerPayload || documentNavigation) {
        const back = new URL(refererSite.root + pathname + url.search, url.origin);
        // A navigation that carries a body (a form POST) must not become a GET,
        // so only a plain document load is redirected back inside the route.
        if (documentNavigation && (request.method === "GET" || request.method === "HEAD")) return Response.redirect(back.toString(), 302);
        try {
          return withCors(request, await serveSiteMirror(request, back, refererSite));
        } catch (error) {
          console.error("site mirror referer route failed", refererSite.root, pathname, String(error));
        }
      }
    }

    // Two mirrors can share a nav path ("/watch/"), so a hard navigation out of
    // one of them is sent back to the page it came from rather than the first
    // site that also claims the path.
    const navSites = refererSite ? [refererSite, ...SITE_MIRROR_LIST.filter((site) => site !== refererSite)] : SITE_MIRROR_LIST;
    for (const site of navSites) {
      if (!isSiteNavPath(site, pathname) || isSiteMirrorPath(site, pathname)) continue;
      // A form POST keeps its body and method; only a document load is moved.
      if (request.method !== "GET" && request.method !== "HEAD") break;
      const back = new URL(site.root + pathname + url.search, url.origin);
      return withCors(request, new Response(null, { status: 302, headers: { location: back.toString() } }));
    }

    for (const site of SITE_MIRROR_LIST) {
      if (!isSiteMirrorPath(site, pathname)) continue;
      // Relative assets resolve against the document's directory, so a mirror
      // root is canonical with its trailing slash: without it the page's own
      // coi-serviceworker.js and loading art resolve one level up and 404.
      if (pathname === site.root) return Response.redirect(url.origin + site.root + "/" + url.search, 308);
      try {
        return withCors(request, await serveSiteMirror(request, url, site));
      } catch (error) {
        console.error("site mirror failed", site.root, pathname, String(error));
        return withCors(request, textError(502, "The " + site.root.split("/").pop() + " route failed"));
      }
    }

    // A mirror whose page builds a file path from the origin root declares that
    // prefix here. Only the declaring mirror may claim it, and a request that
    // more than one of them could own is left alone rather than handed to
    // whichever mirror happens to be listed first.
    const aliasOwners = SITE_MIRROR_LIST.filter((site) =>
      (!refererSite || refererSite === site) && (site.aliases || []).some((prefix) => pathname.startsWith(prefix)));
    const aliasOwner = aliasOwners.length === 1 ? aliasOwners[0] : null;
    if (aliasOwner) {
      const aliased = new URL(request.url);
      aliased.pathname = aliasOwner.root + pathname;
      try {
        return withCors(request, await serveSiteMirror(request, aliased, aliasOwner));
      } catch (error) {
        console.error("site mirror alias failed", aliasOwner.root, pathname, String(error));
        return withCors(request, textError(502, "The " + aliasOwner.root.split("/").pop() + " route failed"));
      }
    }

    if (pathname === TWOV2_ROOT || pathname.startsWith(TWOV2_ROUTE)) {
      try {
        return withCors(request, await serveTwoVTwo(request, url));
      } catch (error) {
        console.error("2v2 route failed", pathname, String(error));
        return withCors(request, textError(502, "The 2v2.io route failed"));
      }
    }

    if (pathname === TOBY_ROOT || pathname.startsWith(TOBY_ROUTE)) {
      try {
        return withCors(request, await serveToby(request, url));
      } catch (error) {
        console.error("toby route failed", pathname, String(error));
        return withCors(request, textError(502, "The Toby Web route failed"));
      }
    }

    if (pathname.startsWith(MOVIE_ROOT)) {
      try {
        if (pathname === MOVIE_ROUTE + "ws" || pathname === MOVIE_ROUTE + "ws/") return serveMovieSocket(request);
        return withCors(request, await serveMovieApp(request, url));
      } catch (error) {
        console.error("movie route failed", pathname, String(error));
        return withCors(request, textError(502, "The movie route failed"));
      }
    }

    // The /mirror/* game page routes were retired when the game documents
    // moved to games/<slug>/ on the arcade (with a Surge fallback), so the old
    // paths answer 404 instead of falling through to the legacy site.
    if (pathname === "/mirror" || pathname.startsWith("/mirror/")) {
      return withCors(request, textError(404, "This game mirror no longer exists"));
    }

    // A mirrored page's own root-absolute asset belongs to that page even when
    // no route claims it, so serve it from the mirror the referer names instead
    // of answering with the legacy fallback. The arcade's own routes keep their
    // meaning: a mirror page may ask for an /approved- file of another game.
    if (refererSite && !insideAMirror && !arcadeOwned) {
      try {
        return withCors(request, await serveSiteMirror(request, new URL(refererSite.root + pathname + url.search, url.origin), refererSite));
      } catch (error) {
        console.error("site mirror referer asset failed", refererSite.root, pathname, String(error));
      }
    }

    // Everything outside the pinned routes is the mirrored legacy Minecraft
    // site, whose launcher, game page and hashed asset paths all need this
    // origin's root.
    if (!pathname.startsWith("/approved-")) {
      return handleLegacyMirror(request, url);
    }

    // A page opened straight from disk sends Origin: null. Only the fixed,
    // public BeamNG pack route accepts that origin; every other route keeps the
    // existing allowlist and still rejects it.
    if (request.headers.get("Origin") === "null" && pathname.startsWith(BEAMNG_PACK_ROUTE)) {
      if (request.method === "OPTIONS") return preflight(request);
      if (request.method !== "GET" && request.method !== "HEAD") {
        return withCors(request, textError(405, "Only GET, HEAD and OPTIONS are supported"));
      }
      return withCors(request, await serveBeamngPack(request, url));
    }
    const denied = denyOrigin(request, env);
    if (denied) return denied;
    if (request.method === "OPTIONS") return preflight(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return withCors(request, textError(405, "Only GET, HEAD and OPTIONS are supported"));
    }
    try {
      return withCors(request, await handleApproved(request, env, url));
    } catch (error) {
      console.error("arcade route failed", pathname, String(error));
      return withCors(request, textError(502, "The approved game route failed"));
    }
  }
};
