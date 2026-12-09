// Curated game/movie player. Static assets run on GitHub Pages.
// Its default transport uses the separately hosted Cloudflare Wisp service; the
// 2v2 card uses the public FreeWisp relay that Seuss Search uses. The movie
// cards use the Worker's HTTP transport, because a Wisp tunnel cannot open a TCP
// socket to a Cloudflare-held movie host.
import { browserLikeTransport } from "./proxy-headers.js";
import { politeTransport } from "./proxy-politeness.js";
let controller;
let controllerRelay = null;
let controllerHttp = false;
let initialization;
let currentStage = "Not started";
const progressListeners = new Set();
const base = new URL("./", import.meta.url).pathname;
const asset = path => base + path;
// Keep in sync with package.json and sw.js. Versioned runtime URLs make a
// returning visitor fetch the matching Scramjet build instead of a cached one.
const RUNTIME_VERSION = "2.1.0";
const runtime = path => asset(path) + "?v=" + RUNTIME_VERSION;
let reloading = false;
function reloadOnce() {
  if (reloading) return;
  reloading = true;
  location.reload();
}
// A freshly updated worker has no frame routes until this page reloads. When a
// new worker takes control of an already-controlled page, reload once so both
// the proxy and the Cookie Clicker injection come from the same build.
function reloadOnWorkerUpdate() {
  if (!("serviceWorker" in navigator) || !navigator.serviceWorker.controller) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => reloadOnce(), { once: true });
}
reloadOnWorkerUpdate();
// An updated worker can stay in "waiting" while another arcade tab is open.
// Promote it once it has installed; the controllerchange listener above then
// reloads this page onto the new worker and its game injection.
function promoteWaitingWorker(reg) {
  if (!reg) return;
  let fallback = 0;
  const promote = worker => {
    if (!worker) return;
    const skip = () => {
      if (worker.state !== "installed") return;
      worker.postMessage("seuss-skip-waiting");
      if (fallback) return;
      // A worker from a build that predates the promotion message can stay
      // waiting forever. If it has not taken over shortly after the message,
      // unregister and reload so the next load installs the current worker
      // cleanly instead of pinning the visitor to an old proxy.
      fallback = setTimeout(async () => {
        if (!reg.waiting) return;
        let last = 0;
        try { last = Number(sessionStorage.getItem("seuss-worker-reload") || 0); } catch (error) {}
        if (Date.now() - last < 10000) return;
        try { sessionStorage.setItem("seuss-worker-reload", String(Date.now())); } catch (error) {}
        console.info("[Seuss player] Waiting worker did not take over; re-registering.");
        try { await reg.unregister(); } catch (error) {}
        reloadOnce();
      }, 2500);
    };
    if (worker.state === "installed") skip();
    else worker.addEventListener("statechange", skip);
  };
  if (reg.installing) promote(reg.installing);
  if (reg.waiting) promote(reg.waiting);
  reg.addEventListener("updatefound", () => promote(reg.installing));
}
// Every host a proxied catalogue card may name, plus the full-tab and fallback
// links the routing audit checks. Direct publisher frames, such as Gorilla Tag,
// live in the routing audit's directHosts set instead of this proxy allowlist.
// The three movie cards frame the Worker's mirror routes for ShuttleTV,
// Projection Studios and Movy; their hosts remain known for fallback tabs.
// Direct publisher frames are validated by scripts/check-arcade-routing.mjs
// rather than being allowed through Scramjet.
const allowed = new Set(["plasma4.github.io", "orteil.dashnet.org", "games-site.github.io", "cdn.jsdelivr.net", "game.azgame.io", "wasm.rip", "shuttletv.pk", "youshows.org", "www.movy.sx", "raw.githack.com", "ripjaw1219.github.io", "c00lkiddtech.github.io", "mollomm1.github.io", "sagaofowlz.github.io", "stg420.github.io", "projection-studios.dogeeats531.workers.dev", "2v2.io", "toby.booksforschool.online", "ftn.zaddy.space", "mclegacy.pages.dev", "seuss-arcade-games.surge.sh", "seuss-arcade-hub.surge.sh", "seuss-movies.surge.sh", "seuss-centipede.surge.sh", "seuss-games-a1.surge.sh", "seuss-games-a2.surge.sh", "seuss-games-a3.surge.sh", "seuss-games-a5.surge.sh", "seuss-bergentruck.surge.sh", "seuss-games-a6.surge.sh", "damonrosshutchins-boop.github.io", "seuss-arcade-relay.damonrosshutchins.workers.dev", "seuss-pvz-fusion.surge.sh", "seuss-pvz-data-b.surge.sh", "seuss-pvz-data-a.surge.sh", "seuss-vice-city.surge.sh", "teaserlua.github.io", "m1stermo.github.io"]);
// Exact entry points on shared hosting domains prevent arbitrary navigation.
const gameEntries = new Set(["https://plasma4.github.io/cookieclicker/","https://games-site.github.io/","https://2v2.io/","https://shuttletv.pk/","https://projection-studios.dogeeats531.workers.dev/","https://www.movy.sx/","https://youshows.org/","https://seuss-arcade-hub.surge.sh/1v1-lol/index.html","https://seuss-arcade-hub.surge.sh/centipede-arcade/index.html","https://seuss-arcade-hub.surge.sh/happywheels/index.html","https://seuss-arcade-hub.surge.sh/mario-kart-64/index.html","https://seuss-arcade-hub.surge.sh/minecraft-18-mods/index.html","https://seuss-arcade-hub.surge.sh/minecraft-18-wrust/index.html","https://seuss-arcade-hub.surge.sh/plants-vs-zombies-ds/index.html","https://seuss-arcade-hub.surge.sh/uwu-client/index.html","https://seuss-arcade-hub.surge.sh/zelda-oot/index.html","https://seuss-arcade-hub.surge.sh/balatro/index.html","https://seuss-arcade-hub.surge.sh/btd6/index.html","https://seuss-arcade-hub.surge.sh/buckshot/index.html","https://seuss-arcade-hub.surge.sh/fnae/index.html","https://seuss-arcade-hub.surge.sh/garten-of-banban/index.html","https://seuss-arcade-hub.surge.sh/lobcorp/index.html","https://seuss-arcade-hub.surge.sh/peak/index.html","https://seuss-arcade-hub.surge.sh/plague-inc/index.html","https://seuss-arcade-hub.surge.sh/pvz-portable/index.html","https://seuss-arcade-hub.surge.sh/repo-halloween/index.html","https://seuss-arcade-hub.surge.sh/run-2/index.html","https://seuss-arcade-hub.surge.sh/slimeranch/index.html","https://seuss-arcade-hub.surge.sh/snow-rider-3d/index.html","https://seuss-arcade-hub.surge.sh/tabs/index.html","https://seuss-arcade-hub.surge.sh/tomb-of-the-mask/index.html","https://seuss-arcade-hub.surge.sh/toby/index.html","https://seuss-arcade-hub.surge.sh/projection/index.html","https://seuss-arcade-hub.surge.sh/movy/index.html","https://seuss-arcade-hub.surge.sh/youshows/index.html","https://seuss-arcade-hub.surge.sh/shuttle/index.html","https://seuss-arcade-hub.surge.sh/old-minecraft/index.html","https://seuss-games-a1.surge.sh/milkman-karlson/index.html","https://seuss-games-a1.surge.sh/minesweeperplus/index.html","https://seuss-games-a2.surge.sh/baldi-remaster/index.html","https://seuss-games-a3.surge.sh/speed-stars/index.html","https://seuss-games-a5.surge.sh/the-man-in-the-window/index.html","https://seuss-bergentruck.surge.sh/index.html","https://cdn.jsdelivr.net/gh/3cfl/balatro-webport@7255b72aaae4b572d171a8ff24ace071aa02f3f7/balatro.html", "https://game.azgame.io/wacky-flip/", "https://ripjaw1219.github.io/super-mario-64-javascript/start.html","https://c00lkiddtech.github.io/md-/","https://mollomm1.github.io/test/","https://sagaofowlz.github.io/hmm/","https://stg420.github.io/ultrakill/","https://raw.githack.com/web-ports/fish/main/index.html", "https://seuss-pvz-fusion.surge.sh/", "https://seuss-vice-city.surge.sh/", "https://teaserlua.github.io/GangBeast-WebPort/index.html","https://m1stermo.github.io/gta2/",      "https://seuss-arcade-games.surge.sh/cheese/index.html", "https://seuss-arcade-games.surge.sh/run2/index.html", "https://seuss-arcade-games.surge.sh/balatro/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/centipede/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/games/karlson/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/games/happy-sheepies/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/games/sonic-exe/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/games/slender/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/games/tattletail/index.html", "https://damonrosshutchins-boop.github.io/centipede-mirror/games/jelly-drift/index.html", "https://damonrosshutchins-boop.github.io/deltatraveler-mirror/index.html", "https://damonrosshutchins-boop.github.io/undertale-yellow-mirror/index.html", "https://damonrosshutchins-boop.github.io/thats-not-my-neighbor-mirror/index.html", "https://damonrosshutchins-boop.github.io/donottakethiscathome-mirror/index.html", "https://damonrosshutchins-boop.github.io/dead-plate-mirror/index.html", "https://seuss-arcade-games.surge.sh/centipede/index.html","https://seuss-centipede.surge.sh/index.html","https://seuss-centipede.surge.sh/index.html?autostart=1", "https://damonrosshutchins-boop.github.io/Geometry-Dash-webport/"]);
const endpoint = "wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/";
// The Worker's HTTP transport route. Local previews run the Worker with
// `npx wrangler dev` on its documented port, so the player uses loopback there
// and the deployed route everywhere else.
const localPreview = location.hostname === "localhost" || location.hostname === "127.0.0.1";
const HTTP_RELAY = (localPreview ? "http://127.0.0.1:8789" : "https://seuss-arcade-relay.damonrosshutchins.workers.dev") + "/http";
const MAX_STARTUP_MS = 15000;
const KEEPALIVE_MS = 15000;
let registration;
let keepaliveTimer;
let proxyPrefix;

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
function report(stage, onProgress) {
  currentStage = stage;
  console.info("[Seuss player]", stage);
  if (typeof onProgress === "function") onProgress(stage);
  for (const listener of progressListeners) listener(stage);
}

// Check the worker's controller import before creating the Scramjet controller.
// A worker that installed after swallowing importScripts errors cannot handshake.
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
// A browser stops an idle service worker after about 30 seconds, and Scramjet's
// worker keeps its frame routing table in module scope. The restarted worker
// has forgotten every prefix, so the next proxied navigation is not intercepted
// and lands on the static host's 404 page instead of the proxy. Pinging keeps
// the worker alive; probeRouting() below verifies it before a frame navigates.
function pingWorker() {
  try {
    // A restarted worker forgets every frame prefix. Re-sending the controller
    // handshake restores them, so an in-game navigation still lands on the
    // proxy instead of the destination's own (often blocked) address.
    if (typeof controller?.setupMessagePort === "function") controller.setupMessagePort();
    else (navigator.serviceWorker.controller || registration?.active)?.postMessage({type: "seuss-sw-keepalive"});
  } catch (error) {
    console.warn("[Seuss player] Service-worker ping failed:", error);
  }
}
async function probeRouting(prefix) {
  try {
    const response = await fetch(new URL(prefix + "route-check", location.href).href, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500)
    });
    // A routed request is answered by the worker (500 for an unknown frame); a
    // 404 comes from the static host, which means the worker is not routing.
    return response.status !== 404;
  } catch {
    return false;
  }
}
async function ensureRouting(controller, prefix, onProgress) {
  if (await probeRouting(prefix)) return true;
  report("Waking the proxy route…", onProgress);
  for (let attempt = 0; attempt < 12; attempt++) {
    // Re-sending the controller handshake both wakes a stopped worker and
    // restores this page's frame prefix in its routing table.
    try {
      if (typeof controller.setupMessagePort === "function") controller.setupMessagePort();
      else pingWorker();
    } catch (error) {
      console.warn("[Seuss player] Route handshake failed:", error);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
    if (await probeRouting(prefix)) return true;
  }
  return false;
}
// A page the archive could not proxy: the static host's 404 page or the worker's
// own error document. Both are safe to retry once the route is restored.
function failedFrameMessage(iframe) {
  let detail = "";
  try { detail = (iframe.contentDocument?.body?.textContent || "").trim().slice(0, 200); } catch {}
  return detail
    ? "This destination could not be loaded through the proxy: " + detail
    : "This destination could not be loaded through the proxy. Try Reload or another item.";
}
export async function frameState(iframe) {
  try {
    const doc = iframe.contentDocument;
    if (!doc) return "loading";
    const text = (doc.body?.textContent || "").slice(0, 400);
    if (/GitHub Pages/i.test(doc.title || "") || /Page not found/i.test(doc.title || "") ||
      /Internal Service Worker Error/i.test(text)) return "failed";
    if (doc.readyState === "complete" && (doc.title || "").trim()) return "loaded";
    return "loading";
  } catch {
    // A proxied page is served from this origin, so reading it cannot throw. An
    // unreadable document is the browser's error page for a destination the
    // frame left the proxy for; report that so the player can recover.
    return iframe.contentWindow ? "left" : "loading";
  }
}
// The one test for "this frame is showing the destination". openProxied uses it
// before it reports success, and the page's load listener uses it before it
// dismisses the loading banner, so a blank document cannot be announced as an
// opened item.
export async function frameIsLoaded(iframe) {
  return (await frameState(iframe)) === "loaded";
}

// Epoxy's Rust/WASM TLS stack reaches hosts that libcurl's older TLS cannot
// handshake with. Surge is one: every player request for a Surge page failed
// with SSL error 35 or "could not connect" on libcurl, while Epoxy loads the
// same page. The hybrid transport below selects Epoxy per request for Surge.
async function makeEpoxy(relay = endpoint) {
  const module = await timeout(import(asset("epoxy/index.mjs")), "Loading Epoxy transport module");
  const EpoxyClient = module.default;
  if (typeof EpoxyClient !== "function") throw new Error("Epoxy transport module did not export a client.");
  const transport = new (politeTransport(browserLikeTransport(EpoxyClient)))({ wisp: relay });
  await timeout(transport.init(), "Starting Epoxy transport", 20000);
  return transport;
}
async function makeLibcurl(relay = endpoint) {
  const module = await timeout(import(asset("libcurl/index.mjs")), "Loading libcurl transport module");
  const LibcurlClient = module.default;
  if (typeof LibcurlClient !== "function") throw new Error("Libcurl transport module did not export a client.");
  return new (politeTransport(browserLikeTransport(LibcurlClient)))({ wisp: relay, connections: [64, 48, 8] });
}
// A game mixes hosts with different network paths. A CORS-enabled host such as
// jsDelivr, GitHub Pages or the Surge hub is fetched directly by the browser;
// a Surge shard without the policy needs Epoxy over Wisp. Use each path where
// it works instead of one global transport, and fall back to the relay.
//
// Surge only sends Access-Control-Allow-Origin when the project publishes a
// `CORS` file. The hub carries one (scripts/build-surge-games.mjs), so its
// pages can be fetched directly; every other Surge shard still uses Epoxy.
const CORS_HOSTS = ["cdn.jsdelivr.net", "raw.githubusercontent.com", "media.githubusercontent.com", "cdn.emulatorjs.org", "github.io", "gitlab.io", "pages.dev", "seuss-arcade-hub.surge.sh"];
function isCorsHost(host) {
  return CORS_HOSTS.some(name => host === name || host.endsWith("." + name));
}
class CorsFetchTransport {
  constructor() { this.ready = true; }
  async init() {}
  async request(remote, method, body, headers, signal) {
    // Only send headers that will not force a CORS preflight: the CDNs expose
    // what a game check needs, and Range is the one extra they allow.
    const outgoing = new Headers();
    for (const [key, value] of headers || []) {
      const name = String(key).toLowerCase();
      if (name === "range" || (name === "content-type" && !/^(GET|HEAD)$/i.test(String(method))))
        outgoing.append(key, value);
    }
    const init = { method, headers: outgoing, signal, redirect: "manual", credentials: "omit" };
    if (body != null && !/^(GET|HEAD)$/i.test(String(method))) {
      init.body = body;
      if (typeof body?.getReader === "function") init.duplex = "half";
    }
    const response = await fetch(remote.href ?? String(remote), init);
    return { body: response.body, headers: [...response.headers], status: response.status, statusText: response.statusText };
  }
  connect(url, protocols, requestHeaders, onopen, onmessage, onclose, onerror) {
    onerror("WebSocket through a CORS fetch is not supported");
  }
}
class HybridTransport {
  constructor(makeEpoxy, makeLibcurl) {
    this.makeEpoxy = makeEpoxy;
    this.makeLibcurl = makeLibcurl;
    this.cors = new CorsFetchTransport();
    this.libcurl = null;
    this.loading = null;
    this.epoxy = null;
    this.epoxyLoading = null;
  }
  get ready() { return true; }
  get transport() { return this.epoxy?.transport || "CORS or libcurl"; }
  async init() {}
  // Epoxy is imported only when a Surge page cannot use CORS. A card that
  // names the CORS-enabled hub therefore never opens the Wisp relay, and a
  // filtered relay cannot hold the player at startup.
  async epoxyClient() {
    if (!this.epoxy) {
      if (!this.epoxyLoading) {
        this.epoxyLoading = this.makeEpoxy()
          .then(client => (this.epoxy = client))
          .catch(error => {
            this.epoxyLoading = null;
            console.warn("[Seuss player] Epoxy transport unavailable:", error);
            throw error;
          });
      }
      await this.epoxyLoading;
    }
    if (!this.epoxy.ready) await this.epoxy.init();
    return this.epoxy;
  }
  async libcurlClient() {
    if (!this.libcurl) {
      if (!this.loading) this.loading = this.makeLibcurl().then(client => (this.libcurl = client));
      await this.loading;
    }
    if (!this.libcurl.ready) await this.libcurl.init();
    return this.libcurl;
  }
  isSurge(host) { return host === "surge.sh" || host.endsWith(".surge.sh"); }
  // Epoxy answers HEAD with a 500; a one-byte ranged GET carries the same
  // status and headers without pulling the whole asset.
  asRangeGet(method, headers) {
    if (!/^HEAD$/i.test(String(method || ""))) return [method, headers];
    return ["GET", [...(Array.isArray(headers) ? headers : []), ["range", "bytes=0-0"]]];
  }
  async request(remote, method, body, headers, signal) {
    const host = String(remote?.hostname || "").toLowerCase();
    if (isCorsHost(host)) {
      try { return await this.cors.request(remote, method, body, headers, signal); }
      catch (error) { console.warn("[Seuss player] Direct CORS request failed; using the relay.", host, error); }
    }
    if (this.isSurge(host)) {
      const epoxy = await this.epoxyClient().catch(error => {
        throw new Error("Surge pages need the relay, which could not start in this browser: " + (error?.message || error));
      });
      [method, headers] = this.asRangeGet(method, headers);
      return epoxy.request(remote, method, body, headers, signal);
    }
    const active = await this.libcurlClient();
    return active.request(remote, method, body, headers, signal);
  }
  connect(url, protocols, requestHeaders, onopen, onmessage, onclose, onerror) {
    let hostname = "";
    try { hostname = new URL(url).hostname.toLowerCase(); } catch {}
    // Scramjet expects the socket controls synchronously, before the Wisp
    // transport finishes starting. Returning nothing made every WebSocket
    // destructure to undefined and fail, which broke matchmaking in games such
    // as 2v2. Forward through a stable pair and drop early sends until the
    // client has answered.
    let controls = null;
    let closed = false;
    const start = client => {
      if (closed) return;
      controls = client.connect(
        url,
        Array.isArray(protocols) ? protocols : (protocols ? [protocols] : []),
        Array.isArray(requestHeaders) ? requestHeaders : [],
        onopen, onmessage, onclose, onerror
      );
    };
    if (this.isSurge(hostname))
      void this.epoxyClient().then(start).catch(onerror);
    else
      void this.libcurlClient().then(start).catch(onerror);
    return [
      data => { try { controls?.[0]?.(data); } catch { /* closing */ } },
      (code, reason) => {
        closed = true;
        try { controls?.[1]?.(code, reason); } catch { /* already closed */ }
      }
    ];
  }
}
// Scramjet's request/response interface over the Worker's HTTP transport. The
// browser cannot set Cookie on fetch(), so the destination's headers travel in
// an encoded side header; the Worker's answer carries Set-Cookie the same way.
// Returning those cookies as ordinary set-cookie headers lets Scramjet's own
// cookie jar store them, so the next request sends its Cookie header here.
function transportBase64(text) {
  const bytes = new TextEncoder().encode(String(text));
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function transportBase64Decode(value) {
  const standard = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "===".slice(0, (4 - standard.length % 4) % 4);
  return new TextDecoder().decode(Uint8Array.from(atob(padded), character => character.charCodeAt(0)));
}
const TRANSPORT_REDIRECT_TEXT = {
  301: "Moved Permanently", 302: "Found", 303: "See Other", 307: "Temporary Redirect", 308: "Permanent Redirect"
};
class WorkerHttpTransport {
  constructor() { this.ready = true; }
  get transport() { return "Worker HTTP"; }
  async init() {}
  async request(remote, method, body, headers, signal) {
    const target = new URL(remote.href ?? String(remote));
    if (target.protocol !== "https:")
      throw new Error("The Worker HTTP transport only carries https addresses.");
    const encoded = [];
    for (const [key, value] of headers || []) encoded.push([String(key), String(value)]);
    const init = {
      method: "POST",
      headers: {
        "x-seuss-target": target.href,
        "x-seuss-method": String(method || "GET").toUpperCase(),
        "x-seuss-headers": transportBase64(JSON.stringify(encoded))
      },
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      signal
    };
    if (body != null && !/^(GET|HEAD)$/i.test(String(method))) {
      init.body = body;
      if (typeof body?.getReader === "function") init.duplex = "half";
    }
    const response = await fetch(HTTP_RELAY, init);
    const rawHeaders = [];
    for (const [key, value] of response.headers) {
      const name = key.toLowerCase();
      if (name.startsWith("x-seuss-") || name.startsWith("access-control-")) continue;
      rawHeaders.push([key, value]);
    }
    const cookies = response.headers.get("x-seuss-set-cookie");
    if (cookies) {
      try {
        for (const cookie of JSON.parse(transportBase64Decode(cookies)))
          rawHeaders.push(["set-cookie", String(cookie)]);
      } catch (error) {
        console.warn("[Seuss player] Transport cookie header could not be read:", error);
      }
    }
    // The Worker cannot hand a cross-origin 3xx back through fetch()'s manual
    // redirect mode, because the browser returns an opaque response for it.
    // It sends the destination and status in side headers instead; turn them
    // back into the real redirect so Scramjet resolves and follows it.
    const redirect = response.headers.get("x-seuss-redirect");
    if (redirect) {
      const status = Number(response.headers.get("x-seuss-redirect-status")) || 302;
      rawHeaders.push(["location", redirect]);
      // Scramjet's own redirect interceptor answers with an empty string body
      // and a status text; match that shape so the service worker can build a
      // real redirect for the frame instead of stalling on a bodyless answer.
      return { body: "", headers: rawHeaders, status, statusText: TRANSPORT_REDIRECT_TEXT[status] || "Redirect" };
    }
    return {
      body: response.body,
      headers: rawHeaders,
      status: response.status,
      statusText: response.statusText
    };
  }
  connect(url, protocols, requestHeaders, onopen, onmessage, onclose, onerror) {
    let socket;
    try {
      const encoded = [];
      for (const [key, value] of requestHeaders || []) encoded.push([String(key), String(value)]);
      const params = new URLSearchParams({
        u: String(url),
        h: transportBase64(JSON.stringify(encoded)),
        p: transportBase64(JSON.stringify(Array.isArray(protocols) ? protocols : (protocols ? [protocols] : [])))
      });
      socket = new WebSocket(HTTP_RELAY.replace(/^http/, "ws") + "?" + params.toString());
    } catch (error) {
      onerror(String(error?.message || error));
      return [() => {}, () => {}];
    }
    socket.binaryType = "arraybuffer";
    socket.onopen = () => onopen("", "");
    socket.onmessage = event => onmessage(event.data);
    socket.onclose = event => onclose(event.code, event.reason);
    socket.onerror = () => onerror("The Worker HTTP socket route failed");
    return [
      data => { try { socket.send(data); } catch { /* closing */ } },
      (code, reason) => { try { socket.close(code, reason); } catch { /* closed */ } }
    ];
  }
}
async function createController(onProgress, relay = endpoint, http = false) {
  report("Registering service worker…", onProgress);
  registration = await timeout(
    navigator.serviceWorker.register(asset("sw.js"), {scope: base, updateViaCache: "none"}),
    "Service-worker registration"
  );
  promoteWaitingWorker(registration);
  report("Activating service worker…", onProgress);
  // Do not await controllerchange: clients.claim() may not immediately attach
  // to this already-open document. A live registration.active worker suffices.
  await timeout(navigator.serviceWorker.ready, "Service-worker activation");
  const worker = registration.active || (await navigator.serviceWorker.getRegistration(base))?.active;
  if (!worker) throw new Error("Service worker is not active; reload the page and try again.");
  report("Checking service-worker runtime…", onProgress);
  await checkWorker(worker);

  report("Loading player scripts…", onProgress);
  for (const src of [
    runtime("scram/scramjet.js"),
    runtime("controller/controller.api.js"),
    runtime("utils/scramjet-utils.js")
  ]) await loadScript(src);

  if (typeof window.$scramjetController?.Controller !== "function") {
    throw new Error("Scramjet controller did not initialize. Check browser console for script errors.");
  }

  report("Preparing game transport…", onProgress);
  // Every outbound request leaves with Chrome-shaped headers, no proxy headers,
  // and a 429/503 that asks for a pause is honoured instead of retried at once.
  // CORS-capable hosts, including the Surge hub, are fetched directly; Epoxy
  // and libcurl are built only when a request actually needs the relay.
  // The HTTP route gets the same 429/503 politeness as the tunnel transports.
  const transport = http
    ? new (politeTransport(WorkerHttpTransport))()
    : new HybridTransport(() => makeEpoxy(relay), () => makeLibcurl(relay));
  console.info("[Seuss player] Transport:", http
    ? "Worker HTTP route"
    : "direct CORS when allowed, Epoxy over Wisp otherwise, libcurl fallback");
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
  report("Initializing Scramjet controller…", onProgress);
  if (typeof instance.wait === "function")
    await timeout(instance.wait(), "Scramjet controller initialization (worker handshake, WebAssembly or browser storage)", 20000);
  report("Scramjet controller ready", onProgress);
  proxyPrefix = instance.prefix || (base + "scramjet/");
  if (!keepaliveTimer) keepaliveTimer = setInterval(pingWorker, KEEPALIVE_MS);
  return instance;
}

// Begin initializing when the dashboard loads, rather than on first Play.
export function warmupPlayer() {
  if (!navigator.serviceWorker || controller || initialization) return;
  initialization = createController(undefined, endpoint, false).then(value => {
    controller = value;
    controllerRelay = endpoint;
    controllerHttp = false;
    return value;
  }).finally(() => { initialization = undefined; });
  // Observe background failures without swallowing them for an active Play request.
  initialization.catch(error => console.warn("[Seuss player] Background warmup failed:", error));
}

// Scramjet stamps a frame handle's routing prefix when the handle is created
// and keeps its own table in the worker. A second handle for one element, or a
// handle whose element was replaced, produces requests that match no frame and
// the worker answers them with 500 "No frame found for request". Keep exactly
// one handle per element and rebuild it only when the controller is replaced.
let frameElement = null, frameHandle = null, frameController = null, frameFresh = false;
function frameHandleFor(controller, iframe) {
  if (!frameHandle || frameElement !== iframe || frameController !== controller) {
    frameHandle = controller.createFrame(iframe);
    frameElement = iframe;
    frameController = controller;
    frameFresh = true;
  }
  return frameHandle;
}

export async function openProxied(iframe, url, onProgress, relay = endpoint, http = false) {
  const target = new URL(url);
  if (target.protocol !== "https:" ||
    ![...allowed].some(host => target.hostname === host || target.hostname.endsWith("." + host))) {
    throw new Error("Only approved games and movie destinations can be opened.");
  }
  if (target.hostname !== "wasm.rip" && target.hostname !== "shuttletv.pk" && !gameEntries.has(target.href)) {
    throw new Error("Only the approved game entry points can be opened here.");
  }
  if (!navigator.serviceWorker)
    throw new Error("This browser does not support service workers.");

  // A card can name its own Wisp relay. The 2v2 card uses FreeWisp because the
  // Worker's TCP tunnel cannot reach Cloudflare-fronted 2v2.io; other cards keep
  // the Worker relay. The movie cards instead use the Worker's HTTP transport,
  // which Cloudflare's own egress can reach. A relay or transport change needs a
  // fresh controller because the transport is bound at startup.
  if (!http) {
    let relayUrl;
    try { relayUrl = new URL(relay); } catch { throw new Error("The player relay URL is not valid."); }
    if (relayUrl.protocol !== "wss:") throw new Error("The player relay must use wss://.");
  }
  if (initialization) { try { await initialization; } catch { /* retried below */ } }
  if (!controller || controllerRelay !== relay || controllerHttp !== http) {
    initialization = createController(onProgress, relay, http).then(value => {
      controller = value;
      controllerRelay = relay;
      controllerHttp = http;
      return value;
    }).finally(() => { initialization = undefined; });
    if (typeof onProgress === "function") {
      onProgress(currentStage);
      progressListeners.add(onProgress);
    }
    try { await initialization; }
    finally { progressListeners.delete(onProgress); }
  }
  report("Opening selected content…", onProgress);
  const prefix = controller.prefix || proxyPrefix || (base + "scramjet/");
  await ensureRouting(controller, prefix, onProgress);
  const frame = frameHandleFor(controller, iframe);
  // createFrame registers the handle with the service worker over its message
  // port. A navigation sent in the same tick can reach the worker first and is
  // answered with "No frame found" (a 500 that Chrome refuses to frame), so the
  // first game after a reload failed while the second one loaded. Let the
  // registration message arrive before the first navigation.
  if (frameFresh) {
    frameFresh = false;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  await timeout(Promise.resolve(frame.go(target.href)), "Starting content");
  // The route can still be lost between the probe and the navigation; a lost
  // route shows up as the host's 404 page, which one retry recovers from.
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const state = await frameState(iframe);
    if (state === "loaded") return true;
    if (state === "failed") {
      report("Proxy route was lost · retrying", onProgress);
      if (!await ensureRouting(controller, prefix, onProgress)) {
        throw new Error("The proxy route could not be restored. Reload the page and try again.");
      }
      await timeout(Promise.resolve(frame.go(target.href)), "Retrying content");
      // Report what the frame actually shows: a destination the relay cannot
      // reach must not look like an arcade that simply did nothing.
      const retryDeadline = Date.now() + 6000;
      while (Date.now() < retryDeadline) {
        const next = await frameState(iframe);
        if (next === "loaded") return true;
        if (next === "failed") break;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new Error(failedFrameMessage(iframe));
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  // The deadline passed while the destination was still loading. Callers keep
  // their own progress UI up instead of announcing a page that never arrived.
  return false;
}
