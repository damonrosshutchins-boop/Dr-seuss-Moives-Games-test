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
  const AD_HOSTS = /^(?:[a-z0-9-]+\.)*(?:adsterra\.com|popads\.net|propellerads\.com|onclickads\.net|google-analytics\.com|googletagmanager\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|googletagservices\.com|adservice\.google\.[a-z.]+|adnxs\.com|amazon-adsystem\.com|criteo\.(?:com|net)|taboola\.com|outbrain\.com|pubmatic\.com|rubiconproject\.com|openx\.net|moatads\.com|adsrvr\.org|casalemedia\.com|sharethrough\.com|teads\.tv|smartadserver\.com|yieldmo\.com|mgid\.com|zedo\.com|advertising\.com|adroll\.com|quantserve\.com|bluekai\.com|demdex\.net|everesttech\.net|bidswitch\.net|33across\.com|gumgum\.com|smaato\.net|inmobi\.com|applovin\.com|unityads\.unity3d\.com|vungle\.com|chartboost\.com|ironsrc\.com|adcolony\.com|fyber\.com|tapjoy\.com|scorecardresearch\.com|sitescout\.com|turn\.com)$/;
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
  // A proxied response is not the byte-for-byte document the origin signed, so
  // the original Subresource Integrity hashes cannot match. Scramjet rewrites
  // URLs and may decode the body; leaving integrity in place makes the browser
  // reject the very stylesheet that makes a site usable (Discord is a clear
  // example). The proxy response is already the trust boundary.
  function stripIntegrity(html) {
    return html.replace(/\sintegrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  }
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
    const patched = resolveBase(stripIntegrity(html), page);
    if (patched === html) return response;
    const headers = new Headers(response.headers);
    // The body was decoded to text, so the encoded length no longer applies.
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(patched, { status: response.status, statusText: response.statusText, headers });
  }
  // Cookie Clicker runs in a cross-origin proxied frame, so the player page
  // cannot reach it to inject the menu. Add the loader to the mirror's HTML
  // instead; it runs inside the game and waits for Game.ready before opening.
  const COOKIE_MIRROR_HOST = "plasma4.github.io";
  async function injectCookieClickerMod(event, response) {
    if (!response || !response.body) return response;
    const target = encodedTarget(event.request.url);
    if (!target || target.hostname !== COOKIE_MIRROR_HOST ||
      (target.pathname !== "/cookieclicker/" && target.pathname !== "/cookieclicker/index.html"))
      return response;
    if (!/text\/html/i.test(response.headers.get("content-type") || "")) return response;
    const html = await response.clone().text();
    if (html.includes("data-seuss-cookie-mod")) return response;
    // A fresh save asks for a language, and that modal would cover the menu we
    // open on boot. Write the same key the game's language picker writes before
    // window.onload reads it. A save that already chose a language is untouched.
    const languageTag = '<script data-seuss-cookie-lang>(function(){try{var k="CookieClickerLang",p="' + COOKIE_MIRROR_HOST + '@",v=localStorage.getItem(k)||localStorage.getItem(p+k);if(!v||v==="undefined")localStorage.setItem(k,"EN");}catch(e){}})()</script>';
    const withLanguage = /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, match => match + languageTag)
      : /<html[^>]*>/i.test(html)
        ? html.replace(/<html[^>]*>/i, match => match + languageTag)
        : languageTag + html;
    const scriptUrl = new URL("assets/cookie-clicker-mod-menu.js?v=__COOKIE_MOD_VERSION__", self.location.href).href;
    const tag = '<script src="' + scriptUrl + '" data-seuss-cookie-mod></script>';
    const patched = /<\/body\s*>/i.test(withLanguage)
      ? withLanguage.replace(/<\/body\s*>/i, tag + "</body>")
      : withLanguage + tag;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(patched, { status: response.status, statusText: response.statusText, headers });
  }
  async function proxyResponse(event) {
    let response = await self.$scramjetController.route(event);
    try {
      response = await rewriteBase(event, response);
    } catch (error) {
      console.warn("[Seuss proxy] Base resolution skipped:", error);
    }
    try {
      return await injectCookieClickerMod(event, response);
    } catch (error) {
      console.warn("[Seuss proxy] Cookie Clicker injection skipped:", error);
      return response;
    }
  }
  // Paper Mario runs a GameCube emulator that needs cross-origin isolation.
  // GitHub Pages cannot send COOP/COEP, and this worker may already control
  // the page when it is opened from the arcade, so add the headers here too.
  // The page's own isolation worker covers direct visits (and older copies of
  // this worker) where this one is not yet in control.
  const COI_PREFIX = new URL("games/paper-mario-ttyd/", root).pathname;
  async function isolatedResponse(request) {
    const response = await fetch(request);
    if (!response || response.status === 0) return response;
    const headers = new Headers(response.headers);
    // fetch() hands back a decoded body while preserving these upstream
    // headers; keeping them would make the browser decode it twice.
    headers.delete("content-encoding");
    headers.delete("content-length");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "credentialless");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
  self.addEventListener("fetch", (event) => {
    const requestUrl = new URL(event.request.url);
    if (requestUrl.origin === self.location.origin && requestUrl.pathname.startsWith(COI_PREFIX)) {
      event.respondWith(isolatedResponse(event.request));
      return;
    }
    if (!controllerLoaded) return;
    try {
      // The page probes a synthetic path under its frame prefix to prove the
      // routing table is still installed. Answer it here instead of letting an
      // unparseable URL reach Scramjet and print a 500 in the console.
      const probeUrl = new URL(event.request.url);
      if (event.request.method === "GET" && probeUrl.pathname.endsWith("/route-check")) {
        event.respondWith(new Response(null, {
          status: 204,
          headers: { "x-seuss-route-check": "1", "cache-control": "no-store" }
        }));
        return;
      }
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
  // An updated worker can stay in "waiting" while another arcade tab is open.
  // Let the player promote it on demand instead of making the visitor close
  // every tab before a proxy fix can take effect.
  self.addEventListener("message", (event) => {
    if (event.data === "seuss-skip-waiting" && typeof self.skipWaiting === "function")
      event.waitUntil(self.skipWaiting());
  });
})();
