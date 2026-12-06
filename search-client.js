// Seuss Search v3 client: unrestricted public-web navigation through a Wisp
// relay, with libcurl and Epoxy behind one per-destination router. Any public
// http(s) destination the relay can resolve. The curated player
// (proxy-client.js) keeps its own allowlist for games.
// Search-specific cache key: an older proxy-fallback.js from v2 does not export
// DualTransport, so a stale HTTP-cached module would break the page after this
// release. Keep these query versions in step with the search-client import in
// seuss-search.html.
import { browserLikeTransport } from "./proxy-headers.js?v=3";
import { politeTransport } from "./proxy-politeness.js?v=3";
import { DualTransport, classifyTransportError, transportErrorHelp } from "./proxy-fallback.js?v=5";
const base = new URL("./", import.meta.url).pathname;
const asset = path => base + path;
// Keep in sync with package.json and sw.js. Versioned runtime URLs make a
// returning visitor fetch the matching Scramjet build instead of a cached one.
const RUNTIME_VERSION = "2.1.0";
const runtime = path => asset(path) + "?v=" + RUNTIME_VERSION;
// A freshly updated worker has no frame routes until this page reloads. Bind
// the page to the worker build it is actually running, once per version.
function reloadOnWorkerUpdate() {
  if (!("serviceWorker" in navigator) || !navigator.serviceWorker.controller) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    try {
      if (sessionStorage.getItem("seuss-worker-runtime") === RUNTIME_VERSION) return;
      sessionStorage.setItem("seuss-worker-runtime", RUNTIME_VERSION);
    } catch { return; }
    location.reload();
  }, { once: true });
}
reloadOnWorkerUpdate();
// A new worker can stay in "waiting" while the old one controls the tab, which
// is especially visible after a Search release because the old worker has no
// route-check endpoint and no SRI cleanup. Promote it, then reload once the new
// worker claims this client. The unregister fallback covers a pre-v3 worker that
// predates the promotion message and would otherwise pin the visitor forever.
function promoteWaitingWorker(reg) {
  if (!reg) return;
  let fallback = 0;
  const promote = worker => {
    if (!worker) return;
    const skip = () => {
      if (worker.state !== "installed") return;
      worker.postMessage("seuss-skip-waiting");
      if (fallback) return;
      fallback = setTimeout(async () => {
        if (!reg.waiting) return;
        let last = 0;
        try { last = Number(sessionStorage.getItem("seuss-worker-reload") || 0); } catch {}
        if (Date.now() - last < 10000) return;
        try { sessionStorage.setItem("seuss-worker-reload", String(Date.now())); } catch {}
        console.info("[Seuss search] Waiting worker did not take over; re-registering.");
        try { await reg.unregister(); } catch {}
        location.reload();
      }, 2500);
    };
    if (worker.state === "installed") skip();
    else worker.addEventListener("statechange", skip);
  };
  if (reg.installing) promote(reg.installing);
  if (reg.waiting) promote(reg.waiting);
  reg.addEventListener("updatefound", () => promote(reg.installing));
}
// The built-in relay is a public community Wisp server. It is not hosted on
// Cloudflare Workers or Render: both of those egress through networks that can
// refuse sockets to Cloudflare-fronted destinations such as discord.com, which
// is what produced libcurl error 35 (SSL connect error). FreeWisp explicitly
// routes Cloudflare-hosted sites through a VPC gateway with end-to-end TLS.
const DEFAULT_RELAY = "wss://wisp.freewisp.org/";
const RELAY_KEY = "seuss-relay";
const ENGINE_KEY = "seuss-engine";
const BLOCKED_RELAY_HOSTS = /(^|\.)(?:workers\.dev|onrender\.com)$/i;
// URL keeps a fully-qualified trailing dot (`foo.workers.dev.`), which would
// otherwise slip past the suffix check and store a forbidden relay. Canonicalize
// in one place and use it for every comparison.
function canonicalHostname(value) {
  return String(value || "").toLowerCase().replace(/\.+$/, "");
}
const onLoopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(canonicalHostname(location.hostname));
const loopbackEndpoint = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";

// Only "custom" is persisted; every older mode (arcade, render, cloudflare)
// becomes the new built-in. The old Worker URL is deliberately forgotten rather
// than carried forward: v3 must not keep using a workers.dev relay just because
// a browser stored it under v2.
export function readRelay() {
  let raw = null, stored = {};
  try { raw = localStorage.getItem(RELAY_KEY); stored = JSON.parse(raw || "{}") || {}; } catch { stored = {}; }
  const custom = typeof stored.custom === "string" ? normalizedRelay(stored.custom) || "" : "";
  // A custom mode without a valid endpoint would otherwise stay selected while
  // silently using the built-in relay, leaving Settings on the wrong button.
  const mode = stored.mode === "custom" && custom ? "custom" : (stored.mode ? "default" : null);
  const relay = { mode, custom };
  // Rewrite credentials, blocked hosts and version-2 records out of storage.
  try {
    if (raw && (stored.mode !== relay.mode || stored.custom !== relay.custom || "cloudflare" in stored))
      localStorage.setItem(RELAY_KEY, JSON.stringify(relay));
  } catch { /* private mode */ }
  return relay;
}

// The relay socket carries every proxied page and its cookies, and its Wisp
// transport is plaintext when the URL is ws://. A plaintext endpoint is only
// acceptable on loopback; https/http input is upgraded rather than used raw.
// Values stored by older builds are normalized here too, not just on save.
function normalizedRelay(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return null; }
  // A URL that carries credentials would store and display a password in the
  // footer and the settings field; a Wisp endpoint never needs one.
  if (url.username || url.password) return null;
  const hostname = canonicalHostname(url.hostname);
  if (BLOCKED_RELAY_HOSTS.test(hostname)) return null;
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:" && loopback) url.protocol = "ws:";
  if (url.protocol === "wss:") return url.href;
  if (url.protocol === "ws:" && loopback) return url.href;
  return null;
}

// Give Settings a specific reason instead of silently dropping a URL.
export function relayUrlError(value) {
  const raw = String(value || "").trim();
  if (!raw) return "Enter a relay URL first.";
  let url;
  try { url = new URL(raw); } catch { return "That is not a valid URL."; }
  if (url.username || url.password) return "Relay URLs cannot contain a username or password.";
  const hostname = canonicalHostname(url.hostname);
  if (BLOCKED_RELAY_HOSTS.test(hostname))
    return "workers.dev and onrender.com relays are blocked in v3. Use a Wisp server on its own domain.";
  if (url.protocol === "wss:") return "";
  if (url.protocol === "ws:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) return "";
  if (url.protocol === "https:" || url.protocol === "http:") {
    return url.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)
      ? "Plaintext http is only allowed for a loopback relay. Use wss:// for a remote one."
      : "";
  }
  return "Use a wss:// relay URL.";
}

export function writeRelay(next) {
  const custom = normalizedRelay(next?.custom) || "";
  const clean = {
    mode: next?.mode === "custom" && custom ? "custom" : "default",
    custom
  };
  try { localStorage.setItem(RELAY_KEY, JSON.stringify(clean)); } catch { /* private mode */ }
  return clean;
}

function pickEndpoint() {
  const relay = readRelay();
  const custom = normalizedRelay(relay.custom);
  if (relay.mode === "custom" && custom) return custom;
  return onLoopback ? loopbackEndpoint : DEFAULT_RELAY;
}

const endpoint = pickEndpoint();

// Proxy engine choice. "auto" and "libcurl" start libcurl; "epoxy" starts the
// Rust/WASM client. Either way the other engine is the fallback, so choosing one
// is a preference about the first attempt, not a one-way bet.
export function readEngine() {
  let value = "";
  try { value = localStorage.getItem(ENGINE_KEY) || ""; } catch { /* private mode */ }
  return ["auto", "libcurl", "epoxy"].includes(value) ? value : "auto";
}
export function writeEngine(mode) {
  const value = ["auto", "libcurl", "epoxy"].includes(mode) ? mode : "auto";
  try { localStorage.setItem(ENGINE_KEY, value); } catch { /* private mode */ }
  return value;
}
export function engineOrder(mode = readEngine()) {
  return mode === "epoxy" ? ["epoxy", "libcurl"] : ["libcurl", "epoxy"];
}
export const relaySource = onLoopback && endpoint === loopbackEndpoint ? "local" : "remote";
// DuckDuckGo's HTML endpoint is the default: it answers with a plain, server-
// rendered results page instead of a JavaScript shell that has to boot inside
// the proxied frame. Its 202 status is normal for this endpoint and still
// carries results. Bing is the second URL because a relay's shared egress
// address can be challenged by either engine; the page then tries the next one
// instead of leaving the reader on the challenge.
const SEARCH_ENGINES = [
  { name: "DuckDuckGo", base: "https://html.duckduckgo.com/html/?q=" },
  { name: "Bing", base: "https://www.bing.com/search?q=" },
  // Mojeek is small enough that its results page is server-rendered and its
  // shared-egress bot policy is less aggressive than the two larger engines.
  { name: "Mojeek", base: "https://www.mojeek.com/search?q=" }
];
const SEARCH_ENDPOINT = SEARCH_ENGINES[0].base;
const MAX_STARTUP_MS = 20000;
const ROUTE_PROBE_MS = 2500;
const PAGE_WAIT_MS = 15000;
let controller;
let initialization;
let transportRouter;
let lastTransportEvent;
let frame;
let activeWorker;
let keepAlive;
// One frame handle per iframe element, as the player does. Scramjet stamps a
// handle's routing prefix when the handle is created, and a second handle for
// the same element produces requests that match no frame.
let frameHandle = null, frameElement = null, frameController = null;

// Browsers stop an idle service worker after ~30s and the relay registry lives
// inside it, so routing silently falls through to the host until something
// wakes the worker. A periodic no-op message keeps it resident.
function keepWorkerWarm(worker) {
  clearInterval(keepAlive);
  keepAlive = setInterval(() => {
    try { worker.postMessage("seuss-keepalive"); }
    catch { clearInterval(keepAlive); keepAlive = undefined; }
  }, 15000);
}

export const relayEndpoint = endpoint;
export { DEFAULT_RELAY, loopbackEndpoint, RELAY_KEY, ENGINE_KEY };

// Settings uses this snapshot for its connection doctor. It is plain data so a
// failed engine can be explained without exposing the transport objects.
export function transportStatus() {
  if (transportRouter && typeof transportRouter.diagnostics === "function")
    return transportRouter.diagnostics();
  const [primary, fallback] = engineOrder();
  return {
    mode: readEngine(), primary, fallback, ready: false, loaded: [], preferences: [],
    events: lastTransportEvent ? [lastTransportEvent] : []
  };
}
export function resetTransportPreferences() {
  transportRouter?.resetPreferences?.();
  return transportStatus();
}
export function transportModeLabel() {
  const status = transportStatus();
  if (!status.ready) return "starting · " + status.primary + " → " + status.fallback;
  return status.primary + " → " + status.fallback;
}
export function explainFailure(error, target) {
  const message = String(error?.message || error || "Unknown error");
  let host = "";
  try { host = new URL(target?.href || String(target)).hostname; } catch { host = ""; }
  const kind = classifyTransportError(message);
  if (kind !== "unknown") return transportErrorHelp(message, host || "the destination");
  return message;
}

// A lost route or a timeout can be a one-off relay hiccup. TLS and destination
// rejections are not retried here because both engines already tried them. A
// route that could not be restored needs a reload, not an immediate rerun.
export function isTransientFailure(error) {
  const message = String(error?.message || error || "");
  if (/could not be restored|did not finish loading|Navigation timed out/i.test(message)) return false;
  const kind = classifyTransportError(message);
  return kind === "timeout" || kind === "connect" || kind === "relay";
}

// Link quality for the relay actually in use. Ping runs on the same WebSocket
// path the tunnel uses; throughput downloads the relay's /speedtest payload, so
// both numbers describe this browser's path to that particular relay.
export function relayHost() {
  try { return new URL(endpoint.replace(/^ws/, "http")).hostname; } catch { return location.hostname; }
}

export function relayHttpOrigin() {
  try { return new URL(endpoint.replace(/^ws/, "http")).origin; } catch { return location.origin; }
}

export function relayLabelOf(url) {
  let host;
  try { host = canonicalHostname(new URL(url.replace(/^ws/, "http")).hostname); } catch { host = canonicalHostname(location.hostname); }
  if (host === "wisp.freewisp.org") return "FreeWisp";
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(host)) return "Local";
  return host;
}

export function relayLabel() { return relayLabelOf(endpoint); }

// True for a page served by any relay this browser knows about, not just the one
// currently selected. A relay cannot tunnel its own HTTP(S) origin, so those
// pages are framed directly; checking only the active relay missed a configured
// mirror whenever the loopback or a custom relay was in use.
export function isRelayOrigin(value) {
  try {
    const origin = new URL(value).origin;
    return relayCandidates().some(candidate => {
      try { return new URL(candidate.endpoint.replace(/^ws/, "http")).origin === origin; }
      catch { return false; }
    });
  } catch {
    return false;
  }
}

// Every relay this browser has configured, so the built-in, an override and the
// local dev relay can be compared side by side.
export function relayCandidates() {
  const relay = readRelay();
  const custom = normalizedRelay(relay.custom);
  const list = [{ key: "default", name: "FreeWisp", endpoint: DEFAULT_RELAY }];
  if (custom && custom !== DEFAULT_RELAY) list.push({ key: "custom", name: relayLabelOf(custom), endpoint: custom });
  if (onLoopback) list.push({ key: "local", name: "Local", endpoint: loopbackEndpoint });
  const seen = new Set();
  return list
    .filter(item => (seen.has(item.endpoint) ? false : seen.add(item.endpoint)))
    .map(item => ({ ...item, active: item.endpoint === endpoint }));
}

// The first connection to a relay pays DNS and TLS setup, so it is a cold-start
// figure rather than a link measurement. Sample one extra time and drop the
// first result.
async function medianPing(url, pings) {
  const samples = [];
  for (let i = 0; i <= pings; i++) {
    const sample = await pingRelay(url, 6000);
    if (sample !== null && i > 0) samples.push(sample);
    if (i < pings) await new Promise(resolve => setTimeout(resolve, 120));
  }
  samples.sort((a, b) => a - b);
  return samples.length ? samples[Math.floor(samples.length / 2)] : null;
}

// Latency for every configured relay at once, so a custom relay is measured even
// when the built-in relay is the one in use.
export async function measureRelayPings(pings = 2) {
  return Promise.all(relayCandidates().map(async target => ({
    ...target,
    ping: await medianPing(target.endpoint, pings)
  })));
}

function pingRelay(url, limit) {
  return new Promise(resolve => {
    const started = performance.now();
    let settled = false;
    let socket;
    let timer;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (socket) socket.close(); } catch { /* already closing */ }
      resolve(value);
    };
    timer = setTimeout(() => finish(null), limit);
    try { socket = new WebSocket(url); } catch { finish(null); return; }
    socket.onopen = () => finish(Math.round(performance.now() - started));
    socket.onerror = () => finish(null);
    socket.onclose = () => finish(null);
  });
}

// ping=null means the relay never answered; ping=0 samples are dropped. mbps is
// null when the payload could not be fetched (no /speedtest, blocked CORS).
export async function measureRelaySpeed({ pings = 3, bytes = 1200000 } = {}) {
  const ping = await medianPing(endpoint, pings);
  let mbps = null;
  // FreeWisp has no CORS-enabled /speedtest, so probing it from the GitHub
  // Pages origin only produces a red console error. Measure throughput only on
  // the local relay or a relay served from this page's own origin; elsewhere the
  // latency figure is still useful and throughput is honestly unavailable.
  const speedtestOrigin = (() => { try { return new URL(relayHttpOrigin()).origin; } catch { return ""; } })();
  // Same-origin only: this also avoids a cross-origin CORS error in the console
  // when a public relay does not expose /speedtest.
  const canMeasureThroughput = speedtestOrigin === location.origin;
  if (bytes > 0 && canMeasureThroughput) {
    try {
      const started = performance.now();
      // A relay that accepts the request but never finishes would otherwise
      // leave both speed pills disabled with no way to retry.
      const response = await fetch(relayHttpOrigin() + "/speedtest?bytes=" + bytes, {
        cache: "no-store",
        signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(12000)
          : undefined
      });
      if (!response.ok) throw new Error("speedtest answered HTTP " + response.status);
      const payload = await response.arrayBuffer();
      const seconds = (performance.now() - started) / 1000;
      if (payload.byteLength > 0 && seconds > 0) mbps = (payload.byteLength * 8) / 1e6 / seconds;
    } catch { mbps = null; }
  }
  return { ping, mbps, label: relayLabel(), endpoint };
}

export function searchUrl(query) {
  return SEARCH_ENDPOINT + encodeURIComponent(String(query || "").trim());
}

// A bare host or IP, optionally with a port, path, query or fragment.
function looksLikeAddress(value) {
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(?::\d+)?([/?#]|$)/i.test(value);
}

// Every engine URL for a plain-text query, in the order they should be tried.
// A full URL or a bare host returns an empty list, because those open directly.
export function searchFallbacks(raw) {
  const value = String(raw || "").trim();
  if (!value || /^https?:\/\//i.test(value)) return [];
  if (!/\s/.test(value) && looksLikeAddress(value)) return [];
  return SEARCH_ENGINES.map(engine => engine.base + encodeURIComponent(value));
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
// Shorts and youtu.be links depend on a client-side redirect that can lose the
// destination query through the proxy. The watch URL is the same video without
// that redirect, so it loads deterministically and keeps the address readable.
function normalizeVideoUrl(url) {
  const host = url.hostname.replace(/^(www|m)\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.split("/")[1] || "";
    if (VIDEO_ID.test(id)) return new URL("https://www.youtube.com/watch?v=" + id);
  }
  if (host === "youtube.com" && url.pathname.startsWith("/shorts/")) {
    const id = url.pathname.split("/")[2] || "";
    if (VIDEO_ID.test(id)) return new URL("https://www.youtube.com/watch?v=" + id);
  }
  return url;
}

// "cats" searches, "example.com" opens a site, and a full URL is used as-is.
export function resolveTarget(raw) {
  const value = String(raw || "").trim();
  if (!value) throw new Error("Type a search or a URL first.");
  if (/^https?:\/\//i.test(value)) return normalizeVideoUrl(new URL(value));
  if (!/\s/.test(value) && looksLikeAddress(value)) return normalizeVideoUrl(new URL("https://" + value));
  return new URL(searchUrl(value));
}

function timeout(promise, name, ms = MAX_STARTUP_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(name + " timed out after " + Math.round(ms / 1000) + " seconds")), ms))
  ]);
}
function loadScript(src) {
  return timeout(new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error("Cannot load required script: " + src));
    document.head.append(script);
  }), "Loading " + src);
}
function report(stage, onStage) {
  console.info("[Seuss search]", stage);
  if (typeof onStage === "function") onStage(stage);
}

// A worker that swallowed an importScripts error cannot complete the handshake.
function checkWorker(worker) {
  return timeout(new Promise((resolve, reject) => {
    const onMessage = event => {
      if (event.data?.type !== "seuss-worker-diagnostics") return;
      navigator.serviceWorker.removeEventListener("message", onMessage);
      if (event.data.loaded) resolve();
      else reject(new Error("Service worker controller failed to load: " +
        (event.data.error || "unknown error") + " (" + event.data.controllerUrl + ")"));
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    try { worker.postMessage("seuss-worker-diagnostics"); }
    catch (error) {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      reject(error);
    }
  }), "Service-worker controller handshake", 5000);
}

// Epoxy is a purpose-built Rust/WASM TLS stack. Auto and libcurl modes start
// with libcurl; Epoxy catches the handshakes its Mbed TLS build cannot finish.
async function makeEpoxy() {
  const module = await timeout(import(asset("epoxy/index.mjs")), "Loading Epoxy transport module");
  const EpoxyClient = module.default;
  if (typeof EpoxyClient !== "function") throw new Error("Epoxy transport module did not export a client.");
  const transport = new (politeTransport(browserLikeTransport(EpoxyClient)))({ wisp: endpoint });
  await timeout(transport.init(), "Starting Epoxy transport", 20000);
  return transport;
}
// libcurl keeps a 40-entry connection cache and only 6 sockets per host, which
// serialises asset-heavy pages: a search results page pulls dozens of files
// from a single host. The middle figure keeps more sockets open than the 6 a
// browser uses, without the 120-wide burst a destination sees as hammering.
async function makeLibcurl() {
  const module = await timeout(import(asset("libcurl/index.mjs")), "Loading libcurl transport module");
  const LibcurlClient = module.default;
  if (typeof LibcurlClient !== "function") throw new Error("Libcurl transport module did not export a client.");
  const transport = new (politeTransport(browserLikeTransport(LibcurlClient)))({ wisp: endpoint, connections: [64, 48, 8] });
  await timeout(transport.init(), "Starting libcurl transport", 25000);
  return transport;
}

async function createController(onStage) {
  report("Registering service worker…", onStage);
  const registration = await timeout(
    navigator.serviceWorker.register(asset("sw.js"), { scope: base, updateViaCache: "none" }),
    "Service-worker registration"
  );
  promoteWaitingWorker(registration);
  report("Activating service worker…", onStage);
  await timeout(navigator.serviceWorker.ready, "Service-worker activation");
  const worker = registration.active || (await navigator.serviceWorker.getRegistration(base))?.active;
  if (!worker) throw new Error("Service worker is not active; reload the page and try again.");
  activeWorker = worker;
  report("Checking service-worker runtime…", onStage);
  await checkWorker(worker);
  keepWorkerWarm(worker);

  report("Loading relay scripts…", onStage);
  // Each of these hangs off the namespace the previous one creates: scramjet.js
  // defines the globals, controller.api.js fills in $scramjetController, and the
  // utils read that controller at load time. Loading them in parallel races, so
  // run them one at a time in this order.
  await loadScript(runtime("scram/scramjet.js"));
  await loadScript(runtime("controller/controller.api.js"));
  await loadScript(runtime("utils/scramjet-utils.js"));

  if (typeof window.$scramjetController?.Controller !== "function") {
    throw new Error("Scramjet controller did not initialize. Check the browser console.");
  }

  report("Connecting to " + relayLabel() + "…", onStage);
  // Build one controller with two interchangeable engines. Only the preferred
  // engine starts here; the second module and its Wisp socket are created on the
  // first failure, so a healthy search does not pay for both. The router keeps
  // the engine choice per destination and never retries a cancelled request.
  const mode = readEngine();
  const [first, second] = engineOrder(mode);
  const transport = new DualTransport({
    primaryName: first,
    fallbackName: second,
    makePrimary: first === "epoxy" ? makeEpoxy : makeLibcurl,
    makeFallback: second === "epoxy" ? makeEpoxy : makeLibcurl,
    mode,
    onEvent: event => { lastTransportEvent = event; }
  });
  transportRouter = transport;
  try {
    await transport.init();
  } catch (error) {
    report("Both proxy engines failed to start", onStage);
    throw error;
  }
  console.info("[Seuss search] Transport: " + first + " first, " + second + " fallback (" + mode + ")");
  const instance = new window.$scramjetController.Controller({
    serviceworker: worker,
    transport,
    config: {
      scramjetPath: runtime("scram/scramjet.js"),
      wasmPath: runtime("scram/scramjet.wasm"),
      injectPath: runtime("controller/controller.inject.js"),
      prefix: base + "scramjet/"
    }
  });
  report("Initializing relay controller…", onStage);
  if (typeof instance.wait === "function")
    await timeout(instance.wait(), "Relay initialization (worker handshake, WebAssembly or storage)", 30000);
  report("Relay ready", onStage);
  return instance;
}

function frameHandleFor(instance, iframe) {
  if (!frameHandle || frameElement !== iframe || frameController !== instance) {
    frameHandle = instance.createFrame(iframe);
    frameElement = iframe;
    frameController = instance;
  }
  return frameHandle;
}
function documentUrl(iframe) {
  try { return iframe.contentDocument?.URL || ""; } catch { return ""; }
}
// A document served by the static host instead of by Scramjet is a lost route:
// it has no Scramjet runtime, and GitHub Pages answers with its own 404 page.
function readFrame(iframe) {
  try {
    const doc = iframe.contentDocument;
    // A proxied document stays on this origin. A null document means the frame
    // left it (an error page or a direct cross-origin redirect), not that the
    // page is still painting.
    if (!doc) return { status: "unknown", title: "", text: "" };
    const title = (doc.title || "").trim();
    const text = (doc.body?.textContent || "").replace(/\s+/g, " ").trim();
    if (doc.readyState !== "complete")
      return { status: "loading", title, text: text.slice(0, 400) };
    // Every proxied HTML document carries Scramjet's runtime, which Scramjet
    // injects before the page's own scripts. A text/html document without it
    // was served by the static host instead of the proxy: its 404 page, an
    // error page, or the worker's failure document. Images, PDFs and other
    // raw proxied files have no runtime either and are not HTML, so they stay
    // loaded.
    const unproxied = !doc.defaultView?.$scramjet;
    // The live Pages service worker sometimes returns its failure as text/plain,
    // so an HTML-only check would report the error document as a successful page.
    const errorDocument = /internal service worker error|proxytransport(?:er)?error|both proxy engines failed|request failed with error code|failed to fetch/i
      .test(title + " " + text.slice(0, 500));
    if (unproxied && (/^text\/html/i.test(doc.contentType || "") || errorDocument))
      return { status: "failed", title, text: text.slice(0, 400) };
    return { status: "loaded", title, text: text.slice(0, 400) };
  } catch {
    return { status: "unknown", title: "", text: "" };
  }
}
// Resolves with the state of the document that replaces `previous`, or with the
// current state when the wait runs out. The waiter starts before navigation, so
// a fast response cannot fire a load event with no listener attached.
function waitForFrame(iframe, previous, ms) {
  return new Promise(resolve => {
    let settled = false;
    let poll, timer;
    const finish = timedOut => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      try { iframe.removeEventListener("load", onLoad); } catch {}
      const state = readFrame(iframe);
      // A timeout on the old document is not a successful load. Without this,
      // a navigation that never changed the frame could be reported as the
      // previous page having loaded in record time.
      if (timedOut && iframe.contentDocument === previous?.doc)
        return resolve({ status: "failed", title: state.title, text: "Navigation timed out before the page changed. The relay may be busy or unable to reach this host." });
      // A load event can fire for an error document before its parser reaches
      // complete. If the new document is still loading at the deadline, or its
      // content is inaccessible, that is a failed navigation, not a slow success.
      if (timedOut && (state.status === "loading" || state.status === "unknown"))
        return resolve({ status: "failed", title: state.title, text: "The page did not finish loading. The relay may be busy or the destination may have closed the connection." });
      resolve(state);
    };
    const inspect = () => {
      const url = documentUrl(iframe);
      if (!url || url === previous?.url) return;
      if (readFrame(iframe).status !== "loading") finish(false);
    };
    const onLoad = () => setTimeout(() => {
      if (iframe.contentDocument === previous?.doc) return;
      // Do not trust the event alone: an error document can fire it while its
      // readyState is still loading. Let the poll finish once the parser does.
      if (readFrame(iframe).status === "loading") return;
      finish(false);
    }, 60);
    poll = setInterval(inspect, 150);
    timer = setTimeout(() => finish(true), ms);
    iframe.addEventListener("load", onLoad);
    inspect();
  });
}
async function navigate(handle, iframe, target) {
  const previous = { doc: iframe.contentDocument, url: documentUrl(iframe) };
  const waiting = waitForFrame(iframe, previous, PAGE_WAIT_MS);
  handle.go(target.href);
  return waiting;
}
// The routing table lives in the service worker, which the browser stops after
// about 30 idle seconds. A navigation without a route lands on the static host's
// 404 page, so prove the route (or restore it) before navigating.
async function probeRouting(prefix) {
  try {
    const response = await fetch(new URL(prefix + "route-check", location.href).href, {
      cache: "no-store",
      signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(ROUTE_PROBE_MS)
        : undefined
    });
    // sw.js answers the synthetic route-check directly. A static host 404, or
    // an older worker that routed the unparseable URL, does not carry the marker.
    return response.status === 204 && response.headers.get("x-seuss-route-check") === "1";
  } catch {
    return false;
  }
}
async function ensureRouting(instance, prefix, onStage) {
  if (await probeRouting(prefix)) return true;
  report("Waking the relay route…", onStage);
  for (let attempt = 0; attempt < 12; attempt++) {
    // Re-running the controller handshake both wakes a stopped worker and
    // restores this page's frame prefix in its routing table.
    try {
      if (typeof instance.setupMessagePort === "function") instance.setupMessagePort();
      else activeWorker?.postMessage("seuss-keepalive");
    } catch (error) {
      console.warn("[Seuss search] Route handshake failed:", error);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
    if (await probeRouting(prefix)) return true;
  }
  return false;
}
export function frameFailure(state, host = "the destination") {
  if (state?.status === "unknown")
    return "The page became inaccessible while loading. The relay may have lost the route; try again.";
  const detail = String(state?.text || "").slice(0, 260).trim();
  if (classifyTransportError(detail) !== "unknown") return transportErrorHelp(detail, host);
  return detail
    ? "The relay could not load this page: " + detail
    : "The relay could not load this page. Try Reload, or open another destination.";
}

// A frame can navigate on its own (a link, Back/Forward, or Reload), so browse()
// cannot be the only guard. When the worker was stopped, that navigation lands
// on the static host's 404; re-prove the route and reload the same proxied
// address, which now matches a frame route and returns the real page.
export async function recoverFrame(iframe, onStage, isCurrent = () => true) {
  if (!controller || frameElement !== iframe) return null;
  const prefix = frameHandle?.prefix || controller.prefix || (base + "scramjet/");
  report("Reconnecting the relay route…", onStage);
  if (!await ensureRouting(controller, prefix, onStage) || !isCurrent()) return null;
  let settle;
  const loaded = new Promise(resolve => {
    let settled = false;
    let timer;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { iframe.removeEventListener("load", onLoad); } catch {}
      resolve();
    };
    const onLoad = () => setTimeout(finish, 80);
    timer = setTimeout(finish, PAGE_WAIT_MS);
    iframe.addEventListener("load", onLoad);
    settle = finish;
  });
  // A newer open may have claimed the frame while the route was repaired.
  if (!isCurrent()) { settle(); return null; }
  let reloaded = true;
  try { iframe.contentWindow.location.reload(); }
  catch { reloaded = false; }
  if (!reloaded) { settle(); return null; }
  await loaded;
  if (!isCurrent()) return null;
  // Give the repaired document a moment to finish parsing before reporting.
  for (let i = 0; i < 50; i++) {
    const state = readFrame(iframe);
    if (state.status !== "loading") return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return isCurrent() ? readFrame(iframe) : null;
}
// Search engines answer a relay's shared egress address with a bot check before
// they answer with results. These are the phrases those pages open with; a
// results page's snippets sit much further down, so only the opening is read.
const CHALLENGE_TEXT = /unusual traffic|verify you are human|complete the following challenge|bots use duckduckgo|checking your browser|enable javascript and cookies to continue|just a moment/i;
export function isChallengePage(state) {
  if (!state || state.status !== "loaded") return false;
  return CHALLENGE_TEXT.test((state.title || "") + " " + String(state.text || "").slice(0, 240));
}
// Scramjet marks rewritten links with its own routing parameters; they are
// transport details, not part of the destination, and leaving them in makes a
// copied address wrong and carries the source page along with it.
const SCRAMJET_PARAMS = new Set(["$rfp", "$rfs", "$module", "$tf", "$pf", "$iframe", "$mode", "$cred", "$dest", "$io", "$fs", "$csr", "$fakedataurl"]);
// The frame's own query string carries Scramjet routing flags, while the
// destination's query is encoded inside the path. Keep the two apart or a watch
// redirect (YouTube Shorts does this) folds `$io` into the video id.
export function destinationFromRoute(prefix, href) {
  if (!prefix || !href || !href.startsWith(location.origin)) return null;
  const at = href.indexOf(prefix);
  if (at < 0) return null;
  const routed = href.slice(at + prefix.length).split("#")[0];
  const destination = routed.split("?")[0];
  try {
    const url = new URL(decodeURIComponent(destination));
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    for (const key of [...url.searchParams.keys()])
      if (SCRAMJET_PARAMS.has(key)) url.searchParams.delete(key);
    return url.href;
  } catch {
    return null;
  }
}
// The proxied document is served from this origin under the frame's Scramjet
// prefix, so its own URL can be recovered when a link inside the page navigates.
export function frameDestination(iframe) {
  try {
    if (!frameHandle || frameElement !== iframe) return null;
    return destinationFromRoute(frameHandle.prefix, iframe.contentWindow.location.href);
  } catch {
    return null;
  }
}
export function frameState(iframe) { return readFrame(iframe); }

// Lightweight readiness check for the in-frame watchdog. It intentionally does
// not read the page text: this runs every second while a navigation is pending.
export function frameReadiness(iframe) {
  try {
    const doc = iframe.contentDocument;
    if (!doc) return "unknown";
    return doc.readyState === "complete" ? "loaded" : "loading";
  } catch {
    return "unknown";
  }
}

// Only a static-host document, or a frame that became inaccessible, is worth a
// route repair. A destination that timed out or whose 500 document names a TLS
// failure is a real load failure; retrying it would double the wait for nothing.
function isRouteLoss(state) {
  // A cross-origin frame is a destination failure, not a route table loss; the
  // static host's own 404 is same-origin and still takes the repair path below.
  if (state.status !== "failed") return false;
  const detail = String(state.text || "");
  if (/did not finish loading|Navigation timed out/i.test(detail)) return false;
  return classifyTransportError(detail) === "unknown";
}

export async function browse(iframe, raw, onStage, isCurrent = () => true) {
  const target = resolveTarget(raw);
  if (target.protocol !== "https:" && target.protocol !== "http:")
    throw new Error("Only http and https pages can be opened.");
  if (!navigator.serviceWorker)
    throw new Error("This browser does not support service workers, which the relay needs.");

  await ensureController(onStage);
  const handle = frameHandleFor(controller, iframe);
  const prefix = handle.prefix || controller.prefix || (base + "scramjet/");
  await ensureRouting(controller, prefix, onStage);
  // A newer open may have claimed the frame while this one waited for the route.
  if (!isCurrent()) return { target, state: { status: "cancelled", title: "", text: "" } };
  report("Opening page…", onStage);
  let state = await navigate(handle, iframe, target);
  if (state.status === "failed" || state.status === "unknown") {
    if (!isCurrent()) return { target, state };
    if (!isRouteLoss(state)) throw new Error(frameFailure(state, target.hostname));
    // The route can still be lost between the probe and the navigation; one
    // repair and one retry recovers it. A destination that still fails is
    // reported instead of being left on a 404 page.
    report("Relay route was lost · retrying", onStage);
    if (!await ensureRouting(controller, prefix, onStage))
      throw new Error("The relay route could not be restored. Reload the page and try again.");
    if (!isCurrent()) return { target, state };
    state = await navigate(handle, iframe, target);
    if (state.status === "failed" || state.status === "unknown")
      throw new Error(frameFailure(state, target.hostname));
  }
  frame = handle;
  return { target, state };
}

export function currentFrame() {
  return frame || null;
}

// The controller costs about a second on a cold page (service worker handshake,
// relay scripts, wasm fetch, wisp websocket). Paying it while the page sits idle
// turns the first search into just a navigation.
export function preconnectRelay() {
  try {
    const origin = relayHttpOrigin();
    for (const rel of ["preconnect", "dns-prefetch"]) {
      if (document.querySelector('link[data-seuss-relay][rel="' + rel + '"]')) continue;
      const link = document.createElement("link");
      link.rel = rel;
      link.href = origin;
      if (rel === "preconnect") link.crossOrigin = "anonymous";
      link.dataset.seussRelay = origin;
      document.head.append(link);
    }
    if (!document.querySelector('link[data-seuss-transport]')) {
      const engine = engineOrder()[0];
      const module = document.createElement("link");
      module.rel = "modulepreload";
      module.href = asset(engine + "/index.mjs");
      module.dataset.seussTransport = engine;
      document.head.append(module);
    }
  } catch { /* hints are optional */ }
}

// One controller per page, whether a search or the idle warm-up starts it. Two
// separate starts raced on ?q= loads and created two Wisp transports and two
// worker registrations for the same frame.
function ensureController(onStage) {
  if (controller) return Promise.resolve(controller);
  if (!initialization) initialization = createController(onStage).then(value => {
    controller = value;
    return value;
  }).finally(() => { initialization = undefined; });
  return initialization;
}

let priming;
export function primeRelay() {
  preconnectRelay();
  if (!navigator.serviceWorker) return Promise.resolve(null);
  if (!priming) {
    priming = ensureController(() => {}).catch(error => {
      console.info("[Seuss search] Warm-up skipped:", error?.message || error);
      return null;
    }).finally(() => { priming = undefined; });
  }
  return priming;
}
