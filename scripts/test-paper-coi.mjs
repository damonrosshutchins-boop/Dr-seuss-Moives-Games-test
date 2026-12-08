// Browser regression checks for Paper Mario's cross-origin isolation.
// The real source pages are served on 127.0.0.1 without COOP/COEP, so both
// paths are exercised: the arcade's root sw.js when it controls the tab, and
// the page's own coi-serviceworker when it does not. The 330 MB disc is
// aborted after its request, so the checks never download the game.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
// Serve the source at the same path GitHub Pages publishes it under, so the
// root worker's registration scope and COI prefix are the deployed ones.
const mount = "/Dr-seuss-Moives-Games-test";
const gateHash = (await readFile(join(root, "gate.js"), "utf8"))
  .match(/PASSWORD_HASH = "([0-9a-f]{64})"/)?.[1];
assert.ok(gateHash, "the Paper Mario isolation test needs the gate digest");

const TYPES = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff2": "font/woff2"
};

const server = createServer(async (request, response) => {
  let pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
  if (pathname === mount) pathname = "/";
  else if (pathname.startsWith(mount + "/")) pathname = pathname.slice(mount.length);
  const file = resolve(root, "." + pathname);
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
const base = `http://127.0.0.1:${server.address().port}${mount}`;
const sleep = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const paperPath = "/games/paper-mario-ttyd/index.html";

async function launch() {
  const preferred = process.env.PLAYWRIGHT_CHANNEL;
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

async function openContext(browser, gate) {
  const context = await browser.newContext({
    serviceWorkers: "allow",
    viewport: { width: 1280, height: 860 }
  });
  if (gate) {
    await context.addInitScript(hash => {
      try {
        localStorage.setItem("seussGate", hash);
        localStorage.setItem("seussLetterPortal", "off");
      } catch { /* storage unavailable */ }
    }, gateHash);
  }
  await context.route("**/*", route => {
    const url = route.request().url();
    if (/disc\.rvz|\.wasm|\.data|\.mp4|\.pck|\.unityweb|archive\.org/i.test(url)) return route.abort();
    return route.continue();
  });
  return context;
}

function watchRequests(context) {
  const seen = [];
  context.on("request", request => seen.push(request.url()));
  return seen;
}

async function pageState(page) {
  return page.evaluate(() => ({
    url: location.href,
    title: document.title,
    coi: window.crossOriginIsolated,
    controller: navigator.serviceWorker && navigator.serviceWorker.controller
      ? navigator.serviceWorker.controller.scriptURL
      : ""
  }));
}

async function checkRequestSet(seen, label) {
  assert.ok(seen.some(url => url.includes(paperPath)),
    label + ": the same-site document was never requested");
  assert.ok(!seen.some(url => url.includes("PaperMarioTheThousandYearDoor_Data/index.html")),
    label + ": the publisher document was requested");
  assert.ok(seen.some(url => url.includes("disc.rvz")),
    label + ": the emulator never asked for its disc");
}

let browser;
try {
  browser = await launch();

  // 1. Direct visit: no arcade root worker, so the page's own worker installs,
  //    reloads once and supplies COOP/COEP.
  {
    const context = await openContext(browser, false);
    const seen = watchRequests(context);
    const page = await context.newPage();
    await page.goto(base + paperPath, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30000 });
    await sleep(2000);
    const state = await pageState(page);
    assert.equal(state.coi, true, "direct page: crossOriginIsolated stayed false");
    assert.equal(state.url, base + paperPath, "direct page: navigated away");
    assert.equal(state.title, "Paper Mario: The Thousand-Year Door");
    assert.match(state.controller, /coi-serviceworker\.js$/, "direct page: the page worker is not controlling");
    await checkRequestSet(seen, "direct page");
    await context.close();
    console.log("Direct Paper Mario page isolation passed.");
  }

  // 2. Arcade: the root worker is active before the card opens, so its COI
  //    branch must isolate the first document without waiting for a nested
  //    worker takeover.
  {
    const context = await openContext(browser, true);
    const seen = watchRequests(context);
    const page = await context.newPage();
    await page.goto(`${base}/index.html#library`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForSelector(".card", { timeout: 30000 });
    const scope = mount + "/";
    await page.evaluate(async (scope) => {
      await navigator.serviceWorker.register(scope + "sw.js", { scope });
      await navigator.serviceWorker.ready;
    }, scope);
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
    const rootController = await page.evaluate(() => navigator.serviceWorker.controller.scriptURL);
    assert.match(rootController, /\/sw\.js$/, "arcade: the root proxy worker is not controlling");

    const card = page.locator(".card", { hasText: "Paper Mario: The Thousand-Year Door" }).first();
    await card.scrollIntoViewIfNeeded();
    const [popup] = await Promise.all([context.waitForEvent("page"), card.locator(".play").click()]);
    await popup.waitForLoadState("domcontentloaded", { timeout: 45000 }).catch(() => {});
    await popup.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 30000 });
    await sleep(2000);
    const state = await pageState(popup);
    assert.equal(state.coi, true, "arcade: crossOriginIsolated stayed false");
    assert.equal(state.url, base + paperPath, "arcade: the tab did not stay on the same-site page");
    assert.ok(state.controller.endsWith("/sw.js"), "arcade: the root worker did not isolate the first document");
    await checkRequestSet(seen, "arcade");
    await popup.close();
    await context.close();
    console.log("Arcade Paper Mario page isolation passed.");
  }

  console.log("Paper Mario isolation browser regression checks passed.");
} finally {
  if (browser) await browser.close().catch(() => {});
  await new Promise(done => server.close(done));
}
