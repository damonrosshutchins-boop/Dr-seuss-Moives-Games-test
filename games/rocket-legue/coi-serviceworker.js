/*! coi-serviceworker v0.1.7 - Guido Zuidhof and contributors, licensed under MIT */
/* Local change: leave cross-origin requests alone. Rewrapping every response below with
   new Response(...) drops its URL, and Firefox then rejects the bucket fetches with
   "NetworkError when attempting to fetch resource". Only documents need COOP/COEP. */
"use strict";

if (typeof window === "undefined") {
  // Service worker: put COOP/COEP on same-origin responses so the page can use
  // SharedArrayBuffer and wasm threads. Cross-origin responses pass through
  // untouched; the local change above is required for the bucket.
  let coepCredentialless = false;
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
  self.addEventListener("message", (event) => {
    if (!event.data) return;
    if (event.data.type === "deregister") {
      self.registration.unregister()
        .then(() => self.clients.matchAll())
        .then((clients) => clients.forEach((client) => client.navigate(client.url)));
    } else if (event.data.type === "coepCredentialless") {
      coepCredentialless = event.data.value;
    }
  });
  self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (new URL(request.url).origin !== self.location.origin) return;
    if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
    const outgoing = coepCredentialless && request.mode === "no-cors"
      ? new Request(request, { credentials: "omit" })
      : request;
    event.respondWith(fetch(outgoing).then((response) => {
      if (response.status === 0) return response;
      const headers = new Headers(response.headers);
      headers.set("Cross-Origin-Embedder-Policy", coepCredentialless ? "credentialless" : "require-corp");
      if (!coepCredentialless) headers.set("Cross-Origin-Resource-Policy", "cross-origin");
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }).catch((error) => console.error(error)));
  });
} else {
  // Page: reload once the service worker controls this page, not when it merely
  // registers. The stock code reloaded on `updatefound`, before activation on
  // Firefox and slow machines, so the reloaded page was still not isolated and
  // the one-shot session marker stopped it from ever trying again.
  const reloadedBySelf = window.sessionStorage.getItem("coiReloadedBySelf");
  window.sessionStorage.removeItem("coiReloadedBySelf");
  const coepDegradeMarker = reloadedBySelf === "coepdegrade";
  const options = {
    shouldRegister: () => !reloadedBySelf,
    shouldDeregister: () => false,
    coepCredentialless: () => true,
    coepDegrade: () => true,
    doReload: () => window.location.reload(),
    quiet: false,
    ...window.coi,
  };
  const worker = navigator.serviceWorker;
  const controller = worker && worker.controller;
  if (controller && !window.crossOriginIsolated) {
    window.sessionStorage.setItem("coiCoepHasFailed", "true");
  }
  const coepHasFailed = window.sessionStorage.getItem("coiCoepHasFailed");
  // One reload per page load, whichever path asks for it (degrade or first
  // control). Without the shared flag a degrade reload falls through to the
  // registration branch and can request a second reload.
  let reloading = false;
  const reloadOnce = (marker) => {
    if (reloading) return;
    reloading = true;
    window.sessionStorage.setItem("coiReloadedBySelf", marker);
    options.doReload();
  };
  if (controller) {
    const degrade = options.coepDegrade() && !(coepDegradeMarker || window.crossOriginIsolated);
    controller.postMessage({
      type: "coepCredentialless",
      value: !(degrade || (coepHasFailed && options.coepDegrade())) && options.coepCredentialless(),
    });
    if (degrade) {
      if (!options.quiet) console.log("Reloading page to degrade COEP.");
      reloadOnce("coepdegrade");
    }
    if (options.shouldDeregister()) controller.postMessage({ type: "deregister" });
  }
  if (!reloading && window.crossOriginIsolated === false && options.shouldRegister()) {
    if (!window.isSecureContext) {
      if (!options.quiet) console.log("COOP/COEP Service Worker not registered, a secure context is required.");
    } else if (!worker) {
      if (!options.quiet) console.error("COOP/COEP Service Worker not registered, perhaps due to private mode.");
    } else {
      const reloadWhenControlled = () => {
        if (reloading || window.crossOriginIsolated || !worker.controller) return;
        if (!options.quiet) console.log("Reloading page to make use of COOP/COEP Service Worker.");
        reloadOnce("controlled");
      };
      worker.register(window.document.currentScript.src).then((registration) => {
        if (!options.quiet) console.log("COOP/COEP Service Worker registered", registration.scope);
        if (worker.controller) reloadWhenControlled();
        else worker.addEventListener("controllerchange", reloadWhenControlled, { once: true });
        // If claim finished between registration and the listener above, `ready`
        // plus a tick gives it one more chance without an endless reload loop.
        worker.ready.then(() => setTimeout(reloadWhenControlled, 500));
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "activated") reloadWhenControlled();
          });
        });
      }, (error) => {
        if (!options.quiet) console.error("COOP/COEP Service Worker failed to register:", error);
      });
    }
  }
}