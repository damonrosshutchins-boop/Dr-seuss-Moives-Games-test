// Small browser regression checks for the Search loading shell and YouTube Shorts.
// The real Search page is used; only search-client.browse() is replaced in the
// UI cases so the relay and network are not part of the test.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GATE_HASH = (await readFile(join(root, "gate.js"), "utf8"))
  .match(/PASSWORD_HASH = "([0-9a-f]{64})"/)?.[1];
assert.ok(GATE_HASH, "the Search browser test needs the gate digest");

const TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2"
};

// A same-origin document is enough to exercise frameState(); this is the
// text/plain failure GitHub Pages' service worker has returned in practice.
const PLAIN_ERROR = "Internal service worker error: ProxyTransportError: failed to fetch";
const PROBE = "<!doctype html><html><body><div id=\"probe\">frame probe</div></body></html>";

const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
  if (pathname === "/__test/plain-error") {
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    response.end(PLAIN_ERROR);
    return;
  }
  if (pathname === "/__test/probe.html") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(PROBE);
    return;
  }
  const file = resolve(root, "." + pathname);
  // Keep the test server to the app's public asset types and out of hidden
  // files (.git, .env), so a local run cannot expose unrelated data.
  const hiddenSegment = pathname.split("/").some(segment => segment.startsWith("."));
  if ((file !== root && !file.startsWith(root + sep)) || hiddenSegment || !TYPES[extname(file)]) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  try {
    const body = await readFile(file);
    response.writeHead(200, { "Content-Type": TYPES[extname(file)] });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});

await new Promise((done, fail) => {
  server.once("error", fail);
  server.listen(0, "127.0.0.1", done);
});
const base = `http://127.0.0.1:${server.address().port}`;

// The wrapper keeps every real namespace export, but stops the page from
// starting a relay. It also returns deterministic browse results so the UI
// cases do not depend on FreeWisp or a destination being online.
const STUB_CLIENT = `
  export * from "/search-client.js?real=1";
  export async function primeRelay() { return null; }
  export async function browse(iframe, raw) {
    window.__browseCalls = (window.__browseCalls || 0) + 1;
    window.__lastBrowse = raw;
    if (raw.includes("unreachable.invalid"))
      throw new Error("getaddrinfo ENOTFOUND unreachable.invalid");
    return { target: new URL(raw), state: { status: "loaded", title: "Test page", text: "" } };
  }
`;

async function launch() {
  const preferred = process.env.PLAYWRIGHT_CHANNEL;
  // "chromium" means the browser installed by `npx playwright install`. With
  // no override, use an installed Chrome first and fall back to Playwright's
  // browser, so a developer usually needs no extra download.
  const attempts = preferred === "chromium"
    ? [undefined]
    : [...new Set([preferred || "chrome", undefined])];
  let lastError;
  for (const channel of attempts) {
    try {
      return await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

let browser;
const contexts = [];

async function contextFor(mode) {
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1280, height: 900 }
  });
  contexts.push(context);
  await context.addInitScript(hash => {
    try {
      localStorage.setItem("seussGate", hash);
      localStorage.setItem("seussLetterPortal", "off");
    } catch { /* storage unavailable */ }
  }, GATE_HASH);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
      return route.abort();
    // Match the client by path so a future cache-version bump cannot silently
    // turn the stub cases into real-relay tests. The probe's ?real=1 import must
    // still reach the real module.
    if (mode === "stub" && url.pathname === "/search-client.js" && url.search !== "?real=1")
      return route.fulfill({ status: 200, contentType: "text/javascript", body: STUB_CLIENT });
    if (mode === "boot" && url.pathname === "/search-client.js" && url.search !== "?real=1")
      return route.abort();
    return route.continue();
  });
  return context;
}

try {
  browser = await launch();
  // 1. The inline watchdog is independent of the client module: with the module
  //    blocked, the page must explain itself rather than sit on a dead shell.
  const bootPage = await (await contextFor("boot")).newPage();
  await bootPage.goto(`${base}/seuss-search.html?boot=1`, { waitUntil: "domcontentloaded" });
  await bootPage.locator("#bootError").waitFor({ state: "visible", timeout: 25000 });
  // performance.now() is relative to this navigation, so browser launch time
  // cannot make this lower bound pass or fail.
  const bootElapsed = await bootPage.evaluate(() => performance.now());
  assert.ok(bootElapsed >= 18000, `watchdog fired too soon (${bootElapsed}ms)`);
  assert.match(await bootPage.locator("#bootError").innerText(), /taking longer than expected/i);
  assert.equal(await bootPage.locator("#bootReload").isVisible(), true);
  await bootPage.close();

  // 1b. The fullscreen control is a state toggle: the click enters fullscreen
  //     and aria-pressed follows. Esc is the browser's own exit, not scripted.
  const fullPage = await (await contextFor("stub")).newPage();
  await fullPage.goto(`${base}/seuss-search.html?fullscreen=1`, { waitUntil: "domcontentloaded" });
  await fullPage.waitForFunction(() => window.__seussReady === true, null, { timeout: 30000 });
  const fullToggle = fullPage.locator("#fullscreenToggle");
  assert.equal(await fullToggle.getAttribute("aria-pressed"), "false");
  await fullToggle.click();
  // The paint follows the browser's fullscreenchange event, so wait for the
  // attribute itself instead of reading it the moment the element appears.
  await fullPage.waitForFunction(() => Boolean(document.fullscreenElement) &&
    document.getElementById("fullscreenToggle").getAttribute("aria-pressed") === "true", null, { timeout: 5000 });
  assert.equal(await fullToggle.getAttribute("aria-pressed"), "true");
  await fullPage.evaluate(() => document.exitFullscreen());
  await fullPage.waitForFunction(() => !document.fullscreenElement &&
    document.getElementById("fullscreenToggle").getAttribute("aria-pressed") === "false", null, { timeout: 5000 });
  assert.equal(await fullToggle.getAttribute("aria-pressed"), "false");
  await fullPage.close();

  // 2. A text/plain error document left by the static host is a failed relay
  //    load, not a successfully loaded page.
  const probePage = await (await contextFor("none")).newPage();
  await probePage.goto(`${base}/__test/probe.html`, { waitUntil: "domcontentloaded" });
  const plainState = await probePage.evaluate(async () => {
    const client = await import("/search-client.js?real=1");
    const frame = document.createElement("iframe");
    frame.src = "/__test/plain-error";
    document.body.append(frame);
    await new Promise((done, fail) => {
      frame.addEventListener("load", () => setTimeout(done, 60), { once: true });
      setTimeout(() => fail(new Error("plain-error frame did not load")), 3000);
    });
    const state = client.frameState(frame);

    // Exercise the real browse() just far enough to prove it normalizes the
    // target before it asks for a relay. A throwing serviceWorker getter stops
    // it immediately after resolveTarget(), without opening a socket.
    const seen = [];
    const NativeURL = window.URL;
    window.URL = class extends NativeURL {
      constructor(...args) {
        super(...args);
        seen.push(String(args[0]));
      }
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      get() { throw new Error("stop after target normalization"); }
    });
    let browseError = "";
    try {
      await client.browse(document.createElement("iframe"), "https://www.youtube.com/shorts/dQw4w9WgXcQ");
    } catch (error) {
      browseError = error.message;
    }
    delete navigator.serviceWorker;
    window.URL = NativeURL;
    return { state, seen, browseError };
  });
  assert.equal(plainState.state.status, "failed");
  assert.match(plainState.state.text, /internal service worker error/i);
  assert.equal(plainState.browseError, "stop after target normalization");
  assert.ok(plainState.seen.includes("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    "real browse() must normalize Shorts before touching the relay");
  await probePage.close();

  // 3. An unreachable destination reaches the retryable error card, including
  //    the one automatic retry for a connect failure. The UI cases stub browse();
  //    the real transport has its own checks in test-search.mjs.
  const unreachablePage = await (await contextFor("stub")).newPage();
  await unreachablePage.goto(
    `${base}/seuss-search.html?target=${encodeURIComponent("https://unreachable.invalid/")}`,
    { waitUntil: "domcontentloaded" }
  );
  await unreachablePage.locator("#err.on").waitFor({ state: "visible", timeout: 8000 });
  assert.match(await unreachablePage.locator("#errText").innerText(), /TCP connection/i);
  assert.match(await unreachablePage.locator("#errText").innerText(), /unreachable\.invalid/i);
  assert.equal(await unreachablePage.locator("#errRetry").isVisible(), true);
  assert.equal(await unreachablePage.evaluate(() => window.__browseCalls), 2);
  await unreachablePage.close();

  // 4. A Shorts URL is normalized before it enters the proxy and the address
  //    bar settles on the deterministic watch URL.
  const shortsPage = await (await contextFor("stub")).newPage();
  await shortsPage.goto(
    `${base}/seuss-search.html?target=${encodeURIComponent("https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share")}`,
    { waitUntil: "domcontentloaded" }
  );
  await shortsPage.waitForFunction(() => window.__browseCalls === 1, null, { timeout: 8000 });
  // The particle loop starts on DOMContentLoaded; let it paint before sampling.
  await shortsPage.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const shorts = await shortsPage.evaluate(() => {
    const canvas = document.querySelector("#monoParticles");
    let ink = 0;
    if (canvas) {
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i]) ink++;
    }
    return {
      address: document.querySelector("#addr").value,
      requested: window.__lastBrowse,
      view: document.querySelector("#view").classList.contains("on"),
      bodyFont: getComputedStyle(document.body).fontFamily,
      wordmarkFont: getComputedStyle(document.querySelector(".wordmark")).fontFamily,
      particleInk: ink
    };
  });
  // The page's real resolveTarget() owns the normalization; the stub only records
  // the raw value it was handed, so this cannot pass by normalizing twice.
  assert.equal(shorts.address, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(shorts.requested, "https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share");
  assert.equal(shorts.view, true);
  assert.match(shorts.bodyFont, /Josefin Sans/);
  assert.match(shorts.wordmarkFont, /Josefin Sans/);
  assert.ok(shorts.particleInk > 0, "the landing particle canvas must draw");
  assert.equal(await shortsPage.evaluate(() => window.__seussReady), true);
  assert.equal(await shortsPage.locator("#bootError").isHidden(), true);
  // Returning Home must restore the landing view and emit a dispersion ring.
  // Wait past the entry-wave timer before instrumenting so this cannot pass on
  // the wrong wave. Particle dots are smaller than 10px, so a larger arc is
  // the dispersion ring itself.
  await shortsPage.waitForTimeout(650);
  await shortsPage.evaluate(() => {
    window.__seussPulseArcs = 0;
    const proto = CanvasRenderingContext2D.prototype;
    const original = proto.arc;
    proto.arc = function (x, y, radius, ...rest) {
      if (this.canvas?.id === "monoParticles" && radius > 10) window.__seussPulseArcs++;
      return original.call(this, x, y, radius, ...rest);
    };
  });
  await shortsPage.locator("#home").click();
  await shortsPage.waitForFunction(() => window.__seussPulseArcs > 0, null, { timeout: 2500 });
  const landing = await shortsPage.evaluate(() => ({
    heroVisible: getComputedStyle(document.getElementById("hero")).display !== "none",
    view: document.getElementById("view").classList.contains("on")
  }));
  assert.equal(landing.heroVisible, true);
  assert.equal(landing.view, false);
  // A successful boot must cancel the watchdog, not merely hide it before the
  // deadline. Keep the page open past 18 seconds and confirm it stays hidden.
  await shortsPage.waitForTimeout(19000);
  assert.equal(await shortsPage.locator("#bootError").isHidden(), true);
  await shortsPage.close();

  console.log("Search browser checks passed: boot watchdog, fullscreen toggle, text/plain relay failure, unreachable host, Shorts→watch, Josefin Sans, particles and landing dispersion.");
} finally {
  await Promise.all(contexts.map(context => context.close().catch(() => {})));
  await browser?.close().catch(() => {});
  await new Promise(done => server.close(done));
}
