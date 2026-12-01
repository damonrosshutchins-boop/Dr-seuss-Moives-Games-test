// GitHub Pages-compatible worker bootstrap.
// Never let a missing or broken dependency abort service-worker installation.
(() => {
  const root = new URL("./", self.location.href);
  // Keep in sync with package.json and the page clients. Changing this import
  // makes the browser install a worker that matches the new Scramjet runtime.
  const RUNTIME_VERSION = "2.1.0";
  const controllerUrl = new URL("controller/controller.sw.js?v=" + RUNTIME_VERSION, root).href;
  let controllerLoaded = false;
  let loadFailure = null;
  try {
    importScripts(controllerUrl);
    controllerLoaded =
      typeof self.$scramjetController !== "undefined" &&
      typeof self.$scramjetController.shouldRoute === "function" &&
      typeof self.$scramjetController.route === "function";
    if (!controllerLoaded) {
      loadFailure = "Controller imported but did not initialize";
    }
  } catch (error) {
    loadFailure = error ? `${error.name || "Error"}: ${error.message || String(error)}${error.stack ? " | " + error.stack : ""}` : "Unknown import failure";
    console.error("Service worker dependency failed:", controllerUrl, error);
  }

  self.addEventListener("message", (event) => {
    if (event.data === "seuss-worker-diagnostics") {
      event.source?.postMessage({
        type: "seuss-worker-diagnostics",
        loaded: controllerLoaded,
        error: loadFailure,
        controllerUrl
      });
    }
  });
  // Ads and trackers are refused here, before the proxy opens a connection for
  // them. The routing prefix encodes the destination host in one path segment,
  // so the target is recovered from that and matched against ad networks only:
  // game and media hosts are never on this list.
  const AD_HOSTS = /^(?:[a-z0-9-]+\.)*(?:doubleclick\.net|googlesyndication\.com|googleadservices\.com|googletagservices\.com|adservice\.google\.[a-z.]+|adnxs\.com|amazon-adsystem\.com|criteo\.(?:com|net)|taboola\.com|outbrain\.com|pubmatic\.com|rubiconproject\.com|openx\.net|moatads\.com|adsrvr\.org|casalemedia\.com|sharethrough\.com|teads\.tv|smartadserver\.com|yieldmo\.com|mgid\.com|zedo\.com|advertising\.com|adroll\.com|quantserve\.com|bluekai\.com|demdex\.net|everesttech\.net|bidswitch\.net|33across\.com|gumgum\.com|smaato\.net|inmobi\.com|applovin\.com|unityads\.unity3d\.com|vungle\.com|chartboost\.com|ironsrc\.com|adcolony\.com|fyber\.com|tapjoy\.com|scorecardresearch\.com|sitescout\.com|turn\.com)$/;
  // The routing prefix encodes the destination in one path segment, so both the
  // ad check and the base rewrite recover it the same way, from one place.
  function encodedTarget(url) {
    let path;
    try { path = new URL(url).pathname; } catch { return null; }
    for (const segment of path.split("/")) {
      if (!segment || segment.length < 8) continue;
      let decoded;
      try { decoded = decodeURIComponent(segment); } catch { continue; }
      if (!/^https?:\/\//i.test(decoded)) continue;
      try { return new URL(decoded); } catch { return null; }
    }
    return null;
  }
  function blockedHost(request) {
    const target = encodedTarget(request.url);
    if (!target) return null;
    const host = target.hostname.toLowerCase();
    return AD_HOSTS.test(host) ? host : null;
  }
  // A page that ships <base href="./"> resolves its build files against this
  // worker's flat routing prefix instead of its own folder, so a port that
  // stitches split parts 404s every one of them. The base only tells the page
  // where relative URLs start, so resolve a relative base against the real page
  // URL before the document arrives and let the proxy encode the absolute
  // target exactly as it does for every other page.
  function resolveBase(html, page) {
    return html.replace(/<base\b[^>]*>/gi, (tag) => {
      const match = tag.match(/(\bhref\s*=\s*)(["']?)([^"'\s>]*)\2/i);
      if (!match) return tag;
      const value = match[3];
      // A base that names an origin, or one protocol-relative to it, is the
      // page's own business; only a relative base depends on the prefix.
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return tag;
      let directory;
      try { directory = new URL(value, page).href; } catch { return tag; }
      return tag.replace(match[0], match[1] + '"' + directory + '"');
    });
  }
  // Read the routed document through a clone so an untouched page keeps its
  // original body; only a page whose base actually moved is rebuilt.
  async function rewriteBase(event, response) {
    if (!response || !response.body ||
      !/text\/html/i.test(response.headers.get("content-type") || "")) return response;
    const page = encodedTarget(event.request.url);
    if (!page) return response;
    const html = await response.clone().text();
    const patched = resolveBase(html, page);
    if (patched === html) return response;
    const headers = new Headers(response.headers);
    // The body was decoded to text, so the encoded length no longer applies.
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(patched, { status: response.status, statusText: response.statusText, headers });
  }
  async function proxyResponse(event) {
    const response = await self.$scramjetController.route(event);
    try {
      return await rewriteBase(event, response);
    } catch (error) {
      console.warn("[Seuss proxy] Base resolution skipped:", error);
      return response;
    }
  }
  self.addEventListener("fetch", (event) => {
    if (!controllerLoaded) return;
    try {
      const blocked = blockedHost(event.request);
      if (blocked) {
        console.info("[Seuss ad block]", blocked);
        event.respondWith(new Response(null, { status: 204, statusText: "Blocked ad host" }));
        return;
      }
      if (self.$scramjetController.shouldRoute(event)) {
        event.respondWith(proxyResponse(event));
      }
    } catch (error) {
      console.error("Worker routing error:", error);
    }
  });
  // waitUntil keeps the worker alive until skipWaiting settles; without it the
  // browser may stop the worker mid-install and leave the old build controlling.
  self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
})();
