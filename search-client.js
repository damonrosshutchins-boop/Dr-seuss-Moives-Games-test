// Seuss Search v2 client: unrestricted public-web navigation through the
// Cloudflare-hosted Wisp relay. Any http(s) destination the relay can resolve.
// The curated player (proxy-client.js) keeps its own allowlist for games.
import { browserLikeTransport } from "./proxy-headers.js";
import { politeTransport } from "./proxy-politeness.js";
import { EpoxyFirstTransport } from "./proxy-fallback.js";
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
// Relay choice lives in localStorage so Settings can switch between the default
// Cloudflare relay and any custom endpoint.
const ARCADE_ENDPOINT = "wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/";
const RELAY_KEY = "seuss-relay";
const onLoopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const loopbackEndpoint = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";

export function readRelay() {
  let raw = null, stored = {};
  try { raw = localStorage.getItem(RELAY_KEY); stored = JSON.parse(raw || "{}") || {}; } catch { stored = {}; }
  // "render" and "cloudflare" are the older stored names for the same relay.
  const mode = ["arcade", "render", "cloudflare", "custom"].includes(stored.mode) ? stored.mode : null;
  // Older builds stored raw input, including URLs with credentials. Return only
  // a normalized endpoint so Settings can never display a stored password.
  const relay = {
    mode: mode === "render" || mode === "cloudflare" ? "arcade" : mode,
    cloudflare: typeof stored.cloudflare === "string"
      ? normalizedRelay(stored.cloudflare) || ARCADE_ENDPOINT
      : ARCADE_ENDPOINT,
    custom: typeof stored.custom === "string" ? normalizedRelay(stored.custom) || "" : ""
  };
  // A legacy value that no longer passes the check is not used or shown, so
  // rewrite the record instead of leaving a password in localStorage forever.
  try {
    if (raw && (stored.custom !== relay.custom || stored.cloudflare !== relay.cloudflare || stored.mode !== relay.mode))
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
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:" && loopback) url.protocol = "ws:";
  if (url.protocol === "wss:") return url.href;
  if (url.protocol === "ws:" && loopback) return url.href;
  return null;
}

export function writeRelay(next) {
  const clean = { ...next };
  if ("custom" in clean) clean.custom = normalizedRelay(clean.custom) || "";
  if ("cloudflare" in clean) clean.cloudflare = normalizedRelay(clean.cloudflare) || ARCADE_ENDPOINT;
  try { localStorage.setItem(RELAY_KEY, JSON.stringify(clean)); } catch { /* private mode */ }
}

function pickEndpoint() {
  const relay = readRelay();
  const custom = normalizedRelay(relay.custom);
  if (relay.mode === "arcade") return normalizedRelay(relay.cloudflare) || ARCADE_ENDPOINT;
  if (relay.mode === "custom" && custom) return custom;
  return onLoopback ? loopbackEndpoint : ARCADE_ENDPOINT;
}

const endpoint = pickEndpoint();
export const relaySource = onLoopback && endpoint === loopbackEndpoint ? "local" : "remote";
// DuckDuckGo's HTML endpoint is the default: it answers with a plain, server-
// rendered results page instead of a JavaScript shell that has to boot inside
// the proxied frame. Its 202 status is normal for this endpoint and still
// carries results. Bing is the second URL because a relay's shared egress
// address can be challenged by either engine; the page then tries the next one
// instead of leaving the reader on the challenge.
const SEARCH_ENGINES = [
  { name: "DuckDuckGo", base: "https://html.duckduckgo.com/html/?q=" },
  { name: "Bing", base: "https://www.bing.com/search?q=" }
];
const SEARCH_ENDPOINT = SEARCH_ENGINES[0].base;
const MAX_STARTUP_MS = 20000;
const ROUTE_PROBE_MS = 2500;
const PAGE_WAIT_MS = 20000;
let controller;
let initialization;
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
export { ARCADE_ENDPOINT, loopbackEndpoint, RELAY_KEY };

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
  try { host = new URL(url.replace(/^ws/, "http")).hostname; } catch { host = location.hostname; }
  if (host.endsWith("workers.dev")) return "Cloudflare";
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(host)) return "Local";
  return host;
}

export function relayLabel() { return relayLabelOf(endpoint); }

// True for a page served by any relay this browser knows about, not just the one
// currently selected. A relay cannot tunnel its own HTTP(S) origin, so those
// pages are framed directly; checking only the active relay missed the default
// Cloudflare mirrors whenever the loopback or a custom relay was in use.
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

// Every relay this browser has configured, so an override and the default can
// be compared side by side instead of only seeing the one currently selected.
export function relayCandidates() {
  const relay = readRelay();
  const cloudflare = normalizedRelay(relay.cloudflare);
  const custom = normalizedRelay(relay.custom);
  const list = [{ key: "arcade", name: "Cloudflare", endpoint: ARCADE_ENDPOINT }];
  if (cloudflare && cloudflare !== ARCADE_ENDPOINT)
    list.push({ key: "cloudflare", name: "Cloudflare", endpoint: cloudflare });
  if (custom) list.push({ key: "custom", name: relayLabelOf(custom), endpoint: custom });
  if (onLoopback) list.push({ key: "local", name: "Local", endpoint: loopbackEndpoint });
  const seen = new Set();
  return list
    .filter(item => (seen.has(item.endpoint) ? false : seen.add(item.endpoint)))
    .map(item => ({ ...item, active: item.endpoint === endpoint }));
}

// The first connection to a relay pays DNS, TLS and (for the Cloudflare Worker)
// Durable Object start-up, so it is a cold-start figure rather than a link
// measurement. Sample one extra time and drop the first result.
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

// Latency for every configured relay at once, so the Cloudflare figure is
// available even when Cloudflare is the relay in use.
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
  if (bytes > 0) {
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

// "cats" searches, "example.com" opens a site, and a full URL is used as-is.
export function resolveTarget(raw) {
  const value = String(raw || "").trim();
  if (!value) throw new Error("Type a search or a URL first.");
  if (/^https?:\/\//i.test(value)) return new URL(value);
  if (!/\s/.test(value) && looksLikeAddress(value)) return new URL("https://" + value);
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

// Epoxy is a purpose-built Rust/WASM TLS stack. It initialises faster than
// libcurl, but it is pickier about unusual servers, so it goes first and
// libcurl (built only when needed) catches anything it cannot finish.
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
  return new (politeTransport(browserLikeTransport(LibcurlClient)))({ wisp: endpoint, connections: [64, 48, 8] });
}

async function createController(onStage) {
  report("Registering service worker…", onStage);
  const registration = await timeout(
    navigator.serviceWorker.register(asset("sw.js"), { scope: base, updateViaCache: "none" }),
    "Service-worker registration"
  );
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

  report("Connecting to the Cloudflare relay…", onStage);
  // Hand the Controller an Epoxy-first transport. If Epoxy cannot load or start,
  // the catch builds libcurl instead, so a missing Epoxy runtime never blocks a
  // search. If Epoxy starts but a later request fails, the wrapper switches.
  let transport;
  try {
    transport = new EpoxyFirstTransport(await makeEpoxy(), makeLibcurl);
    console.info("[Seuss search] Transport: Epoxy (libcurl on failure)");
  } catch (error) {
    console.warn("[Seuss search] Epoxy unavailable; using libcurl.", error);
    report("Epoxy unavailable · using libcurl…", onStage);
    transport = await makeLibcurl();
    console.info("[Seuss search] Transport: libcurl");
  }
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
    if (!doc) return { status: "loading", title: "", text: "" };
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
    if (unproxied && /^text\/html/i.test(doc.contentType || "") && !/^about:blank/i.test(doc.URL || ""))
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
    const finish = () => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      try { iframe.removeEventListener("load", onLoad); } catch {}
      resolve(readFrame(iframe));
    };
    const inspect = () => {
      const url = documentUrl(iframe);
      if (!url || url === previous?.url) return;
      if (readFrame(iframe).status !== "loading") finish();
    };
    const onLoad = () => setTimeout(() => {
      if (iframe.contentDocument === previous?.doc) return;
      finish();
    }, 60);
    poll = setInterval(inspect, 150);
    timer = setTimeout(finish, ms);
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
    // A routed request is answered by the worker (a 500 for an unknown frame); a
    // 404 comes from the static host, which means the worker is not routing.
    return response.status !== 404;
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
export function frameFailure(state) {
  const detail = String(state?.text || "").slice(0, 160).trim();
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
// The proxied document is served from this origin under the frame's Scramjet
// prefix, so its own URL can be recovered when a link inside the page navigates.
export function frameDestination(iframe) {
  try {
    if (!frameHandle || frameElement !== iframe) return null;
    const href = iframe.contentWindow.location.href;
    if (!href.startsWith(location.origin)) return null;
    const prefix = frameHandle.prefix;
    const at = prefix ? href.indexOf(prefix) : -1;
    if (at < 0) return null;
    const url = new URL(decodeURIComponent(href.slice(at + prefix.length).split("#")[0]));
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    for (const key of [...url.searchParams.keys()])
      if (SCRAMJET_PARAMS.has(key)) url.searchParams.delete(key);
    return url.href;
  } catch {
    return null;
  }
}
export function frameState(iframe) { return readFrame(iframe); }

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
  if (state.status === "failed") {
    // The route can still be lost between the probe and the navigation; one
    // repair and one retry recovers it. A destination that still fails is
    // reported instead of being left on a 404 page.
    if (!isCurrent()) return { target, state };
    report("Relay route was lost · retrying", onStage);
    if (!await ensureRouting(controller, prefix, onStage))
      throw new Error("The relay route could not be restored. Reload the page and try again.");
    if (!isCurrent()) return { target, state };
    state = await navigate(handle, iframe, target);
    if (state.status === "failed") throw new Error(frameFailure(state));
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
      const module = document.createElement("link");
      module.rel = "modulepreload";
      module.href = asset("epoxy/index.mjs");
      module.dataset.seussTransport = "epoxy";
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
