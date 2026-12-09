// Browser regression checks for the arcade's direct launch state machine.
// The real index.html and card handler are used; only the direct target is
// answered locally so the checks do not depend on a third-party host.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GATE_HASH = (await readFile(join(root, "gate.js"), "utf8"))
  .match(/PASSWORD_HASH = "([0-9a-f]{64})"/)?.[1];
assert.ok(GATE_HASH, "the launch browser test needs the gate digest");

const TARGET = "https://damonrosshutchins-boop.github.io/Geometry-Dash-webport/";
const GAME_PAGE = "<!doctype html><html><head><title>Test game</title></head><body>test game</body></html>";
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

const server = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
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
const base = `http://127.0.0.1:${server.address().port}`;
const sleep = milliseconds => new Promise(done => setTimeout(done, milliseconds));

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

let browser;
let context;
try {
  browser = await launch();
  context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });
  await context.addInitScript(hash => {
    try {
      localStorage.setItem("seussGate", hash);
      localStorage.setItem("seussLetterPortal", "off");
    } catch { /* storage unavailable */ }
  }, GATE_HASH);

  let mode = "normal";
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === TARGET) {
      if (request.method() === "HEAD") {
        if (mode === "probe-fail" || mode === "late-fail") return route.abort("failed");
        return route.fulfill({ status: 200, contentType: "text/html", body: GAME_PAGE });
      }
      if (request.resourceType() === "document") {
        if (mode === "no-frame") return new Promise(() => {});
        if (mode === "late-fail") await sleep(6500);
        if (mode === "late-success") await sleep(17000);
        if (mode === "final-deadline") await sleep(23000);
        return route.fulfill({ status: 200, contentType: "text/html", body: GAME_PAGE });
      }
      return route.abort();
    }
    if (url.pathname === "/index.html" && mode === "final-deadline") {
      const html = await readFile(join(root, "index.html"), "utf8");
      const shortened = html.replace("const DIRECT_STILL_LOADING_MS=45000;", "const DIRECT_STILL_LOADING_MS=2500;");
      assert.notEqual(shortened, html, "the final-deadline test must shorten the real deadline");
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: shortened
      });
    }
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return route.continue();
    return route.abort();
  });

  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(String(error.message || error)));
  await page.goto(`${base}/index.html#library`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".card", { timeout: 30000 });
  const card = page.locator(".card", { hasText: "Geometry Dash (Webport)" }).first();
  await card.scrollIntoViewIfNeeded();

  const state = () => page.evaluate(() => ({
    viewer: !document.getElementById("viewer").classList.contains("hidden"),
    status: document.getElementById("viewerStatus").textContent.trim(),
    alert: document.getElementById("viewerAlert").classList.contains("hidden")
      ? ""
      : document.getElementById("viewerAlert").textContent.trim(),
    progress: document.getElementById("playerProgress").classList.contains("hidden")
      ? "hidden"
      : "shown"
  }));
  const open = () => page.waitForSelector("#viewer:not(.hidden)", { timeout: 10000 });
  const waitStatus = (pattern, timeout = 10000) => page.waitForFunction(
    source => new RegExp(source).test(document.getElementById("viewerStatus").textContent),
    pattern.source,
    { timeout }
  );
  const close = async () => {
    await page.click("#closeViewer");
    await page.waitForFunction(
      () => document.getElementById("viewer").classList.contains("hidden"),
      null,
      { timeout: 5000 }
    );
    await page.waitForTimeout(250);
  };

  // A click anywhere on the card opens it, not only the small Play button.
  mode = "normal";
  await card.locator("h3").click();
  await open();
  await waitStatus(/^Game page opened$/);
  let snapshot = await state();
  assert.equal(snapshot.viewer, true);
  assert.equal(snapshot.status, "Game page opened");
  assert.equal(snapshot.progress, "hidden");
  await close();

  // A failed probe must not replace a frame that already loaded.
  mode = "probe-fail";
  await card.locator(".play").click();
  await open();
  await waitStatus(/^Game page opened$/);
  await page.waitForFunction(
    () => /connection check did not answer/.test(document.getElementById("viewerAlert").textContent),
    null,
    { timeout: 5000 }
  );
  snapshot = await state();
  assert.equal(snapshot.status, "Game page opened");
  assert.equal(snapshot.progress, "hidden");
  assert.match(snapshot.alert, /connection check did not answer/);
  await close();

  // A frame that misses the grace period shows the failure, then replaces it
  // when the document finally arrives.
  mode = "late-fail";
  await card.locator(".play").click();
  await open();
  await waitStatus(/Game did not answer/, 8000);
  snapshot = await state();
  assert.match(snapshot.status, /Game did not answer/);
  await waitStatus(/^Game page opened$/, 8000);
  snapshot = await state();
  assert.equal(snapshot.status, "Game page opened");
  assert.equal(snapshot.progress, "hidden");
  assert.match(snapshot.alert, /opened after a slow start/);
  await close();

  // Probe success plus a frame past the 15s deadline is reported as still
  // loading with a way out, and a late document still switches to opened.
  mode = "late-success";
  await card.locator(".play").click();
  await open();
  await waitStatus(/Still loading/, 20000);
  snapshot = await state();
  assert.match(snapshot.status, /Still loading/);
  assert.equal(snapshot.progress, "shown");
  assert.match(snapshot.alert, /answered but has not loaded yet/);
  await waitStatus(/^Game page opened$/, 8000);
  snapshot = await state();
  assert.equal(snapshot.status, "Game page opened");
  assert.equal(snapshot.progress, "hidden");
  assert.match(snapshot.alert, /opened after a slow start/);
  await close();

  // A probe that answers while the document never loads cannot spin silently.
  mode = "no-frame";
  await card.locator(".play").click();
  await open();
  await waitStatus(/Still loading/, 20000);
  snapshot = await state();
  assert.match(snapshot.status, /Still loading/);
  assert.equal(snapshot.progress, "shown");
  assert.match(snapshot.alert, /answered but has not loaded yet/);
  // Closing while the document request is still pending must release the
  // launch state so the next game opens normally.
  await close();
  assert.equal((await state()).viewer, false);
  mode = "normal";
  await card.locator(".play").click();
  await open();
  await waitStatus(/^Game page opened$/);
  await close();

  // A frame that never finishes becomes a visible failure after the final
  // deadline, while a document arriving later still recovers to opened.
  mode = "final-deadline";
  await page.goto(`${base}/index.html?final-deadline=1#library`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".card", { timeout: 30000 });
  await card.scrollIntoViewIfNeeded();
  await card.locator(".play").click();
  await open();
  await waitStatus(/Still loading/, 20000);
  await waitStatus(/Game did not answer/, 6000);
  snapshot = await state();
  assert.equal(snapshot.progress, "shown");
  assert.match(snapshot.alert, /did not finish loading/);
  await waitStatus(/^Game page opened$/, 8000);
  snapshot = await state();
  assert.equal(snapshot.progress, "hidden");
  assert.match(snapshot.alert, /opened after a slow start/);
  await close();

  // The Surge hub's EmulatorJS and Unity launchers are published with this
  // site, so their cards frame ./games/<id>/index.html and never request the
  // hub. The launcher needs no network to prove the local launch path.
  const hubRequests = [];
  page.on("request", request => {
    try {
      if (new URL(request.url()).hostname === "seuss-arcade-hub.surge.sh") hubRequests.push(request.url());
    } catch { /* data: and blob: URLs */ }
  });
  const zelda = page.locator(".card", { hasText: "The Legend of Zelda" }).first();
  await zelda.scrollIntoViewIfNeeded();
  await zelda.locator(".play").click();
  await open();
  // The Zelda launcher starts the emulator on its own and reports progress, so
  // the shell keeps its loading banner. The routing claim is the frame's src.
  await page.waitForFunction(
    () => /\/games\/zelda-oot\/index\.html$/.test(document.getElementById("frame").getAttribute("src") || ""),
    null,
    { timeout: 10000 }
  );
  const localFrame = await page.evaluate(() => document.getElementById("frame").getAttribute("src"));
  assert.match(localFrame, /\/games\/zelda-oot\/index\.html$/);
  // The launcher starts by itself and messages the shell. Every remote request
  // is blocked here, so its first message is either a check or the failure.
  await page.waitForFunction(
    () => /^(Checking the emulator|Downloading the game file|Could not start the game|Game opened)/.test(
      document.getElementById("viewerStatus").textContent
    ),
    null,
    { timeout: 15000 }
  );
  assert.deepEqual(hubRequests, []);
  await close();
  assert.deepEqual(pageErrors, []);

  console.log("Direct launch browser regression checks passed.");
} finally {
  if (context) await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  await new Promise(done => server.close(done));
}
