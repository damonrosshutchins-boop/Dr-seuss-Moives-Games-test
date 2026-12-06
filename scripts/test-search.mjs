// Search v3 regression checks. These are transport/policy tests, not a browser
// test: they prove the failure modes that produced v2's SSL 35 lock-in cannot
// return silently, and that a saved Workers/Render relay is forgotten.
import assert from "node:assert/strict";
import { DualTransport, classifyTransportError, isAbort } from "../proxy-fallback.js";

const host = { href: "https://discord.com/" };
const tls = new Error("Request failed with error code 35: SSL connect error");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function fakeClient(name, { fail = null, connects = [] } = {}) {
  return async () => {
    connects.push(name);
    return {
      ready: true,
      request: async () => {
        if (fail) throw fail;
        return { ok: true, engine: name };
      },
      connect: (url, protocols, headers, onopen, onmessage, onclose, onerror) => {
        if (fail) setTimeout(() => onerror(String(fail.message || fail)), 0);
        else setTimeout(() => onopen("wisp", []), 0);
        return [() => {}, () => {}];
      }
    };
  };
}

{
  const calls = [];
  const router = new DualTransport({
    makePrimary: fakeClient("libcurl", { fail: tls, connects: calls }),
    makeFallback: fakeClient("epoxy", { connects: calls }),
    primaryName: "libcurl",
    fallbackName: "epoxy"
  });
  const first = await router.request(host, "GET");
  assert.equal(first.engine, "epoxy", "TLS 35 should fall through to the other engine");
  assert.deepEqual(calls, ["libcurl", "epoxy"]);
  const preferences = router.diagnostics().preferences;
  assert.equal(preferences.length, 1);
  assert.equal(preferences[0].host, "discord.com");
  assert.equal(preferences[0].engine, "epoxy");
  const second = await router.request(host, "GET");
  assert.equal(second.engine, "epoxy", "the working engine should be remembered");
  assert.deepEqual(calls, ["libcurl", "epoxy"], "both engines should be loaded only once");
  router.resetPreferences();
  assert.deepEqual(router.diagnostics().preferences, [], "clearing the doctor should clear host memory");
}

{
  const calls = [];
  const router = new DualTransport({
    makePrimary: fakeClient("one", { connects: calls }),
    makeFallback: fakeClient("two", { connects: calls }),
    primaryName: "one",
    fallbackName: "two"
  });
  await router.request({ href: "https://example.com/" }, "GET");
  assert.deepEqual(router.diagnostics().preferences, [], "primary successes should not fill the exception map");
}

{
  const calls = [];
  const router = new DualTransport({
    makePrimary: fakeClient("one", { fail: tls, connects: calls }),
    makeFallback: fakeClient("two", { connects: calls }),
    primaryName: "one",
    fallbackName: "two"
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => router.request(host, "GET", null, null, controller.signal), error => error.name === "AbortError");
  assert.deepEqual(calls, [], "an already-aborted request must not start either engine");
}

{
  const calls = [];
  const router = new DualTransport({
    makePrimary: fakeClient("one", { fail: tls, connects: calls }),
    makeFallback: fakeClient("two", { connects: calls }),
    primaryName: "one",
    fallbackName: "two"
  });
  await assert.rejects(() => router.request(host, "POST", "body"), /could not send POST/);
  assert.deepEqual(calls, ["one"], "a non-safe request must not be replayed");
  const preferences = router.diagnostics().preferences;
  assert.equal(preferences[0]?.engine, "two", "the next request should use the other engine");
}

{
  const calls = [];
  const router = new DualTransport({
    makePrimary: fakeClient("one", { fail: tls, connects: calls }),
    makeFallback: fakeClient("two", { connects: calls }),
    primaryName: "one",
    fallbackName: "two"
  });
  const result = await router.request(host, "OPTIONS");
  assert.equal(result.engine, "two", "CORS preflights are safe to retry");
  assert.deepEqual(calls, ["one", "two"]);
}

{
  const calls = [];
  const router = new DualTransport({
    makePrimary: fakeClient("one", { fail: tls, connects: calls }),
    makeFallback: fakeClient("two", { connects: calls }),
    primaryName: "one",
    fallbackName: "two"
  });
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebSocket failover timed out")), 1000);
    router.connect("https://discord.com/gateway", "wisp", {}, protocol => {
      clearTimeout(timer);
      resolve(protocol);
    }, () => {}, () => {}, reject);
  });
  assert.equal(await opened, "wisp");
  assert.deepEqual(calls, ["one", "two"], "a failed WebSocket handshake should try the other engine");
}

assert.equal(classifyTransportError(tls), "tls");
assert.equal(classifyTransportError(new Error("operation timed out")), "timeout");
assert.equal(classifyTransportError(new Error("connection refused")), "connect");
assert.equal(isAbort(new Error("The operation was aborted.")), true);

// search-client.js only needs these browser globals at import time; none of the
// functions tested here touch the DOM.
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
Object.defineProperty(globalThis, "location", {
  value: {
    hostname: "example.com",
    host: "example.com",
    protocol: "https:",
    origin: "https://example.com",
    href: "https://example.com/seuss-search.html"
  },
  configurable: true
});
const memory = new Map();
const storage = {
  getItem: key => memory.has(key) ? memory.get(key) : null,
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: key => memory.delete(key)
};
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });

const search = await import("../search-client.js?test=relay-policy");

assert.equal(search.relayUrlError("wss://foo.workers.dev/wisp/").length > 0, true);
assert.equal(search.relayUrlError("wss://foo.workers.dev./wisp/").length > 0, true);
assert.equal(search.relayUrlError("wss://foo.onrender.com./wisp/").length > 0, true);
assert.equal(search.relayUrlError("wss://wisp.freewisp.org/"), "");
assert.equal(search.relayLabelOf("wss://WISP.FREEWISP.ORG./"), "FreeWisp");

memory.set("seuss-relay", JSON.stringify({
  mode: "cloudflare",
  custom: "wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/"
}));
assert.deepEqual(search.readRelay(), { mode: "default", custom: "" });
assert.equal(JSON.parse(memory.get("seuss-relay")).mode, "default", "a saved v2 relay should be rewritten");

memory.set("seuss-relay", JSON.stringify({ mode: "custom", custom: "wss://bad.workers.dev./wisp/" }));
assert.deepEqual(search.readRelay(), { mode: "default", custom: "" });
assert.deepEqual(search.writeRelay({ mode: "custom", custom: "wss://bad.onrender.com./wisp/" }), {
  mode: "default",
  custom: ""
});
assert.deepEqual(search.writeRelay({ mode: "custom", custom: "wss://relay.example.com/wisp/" }), {
  mode: "custom",
  custom: "wss://relay.example.com/wisp/"
});

assert.deepEqual(search.engineOrder("auto"), ["libcurl", "epoxy"]);
assert.deepEqual(search.engineOrder("libcurl"), ["libcurl", "epoxy"]);
assert.deepEqual(search.engineOrder("epoxy"), ["epoxy", "libcurl"]);
assert.equal(search.searchFallbacks("discord").length, 3);
assert.equal(search.resolveTarget("discord.com").href, "https://discord.com/");
assert.equal(
  search.resolveTarget("https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share").href,
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "Shorts should open the deterministic watch URL"
);
assert.equal(search.resolveTarget("youtu.be/dQw4w9WgXcQ").href, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
assert.equal(
  search.resolveTarget("m.youtube.com/shorts/dQw4w9WgXcQ").href,
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "the mobile Shorts host should normalize too"
);
assert.equal(
  search.destinationFromRoute(
    "/scramjet/abc/123/",
    "https://example.com/scramjet/abc/123/https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ?%24io=https%3A%2F%2Fwww.youtube.com&%24rfs="
  ),
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "Scramjet's outer routing flags must not become part of a YouTube video id"
);
assert.equal(search.isTransientFailure(new Error("operation timed out")), true);
assert.equal(search.isTransientFailure(tls), false, "TLS failures have already tried both engines");
assert.equal(search.isTransientFailure(new Error("The relay route could not be restored. Reload the page and try again.")), false);
assert.match(search.frameFailure({ status: "unknown" }), /inaccessible/);

console.log("Search v3 checks passed: TLS failover, abort safety, safe-method retry, WebSocket failover, host memory, relay policy and migration, Shorts routing, inaccessible-frame handling and transient retry policy.");
