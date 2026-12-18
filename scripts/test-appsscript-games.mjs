// Plays every game in the Apps Script arcade inside Chromium, from a local
// render of the same templates Code.gs evaluates. It is a behaviour and layout
// check, not a test of Google's deployment: the live route is checked after
// `clasp update-deployment`.
import fs from "node:fs/promises";
import http from "node:http";
import vm from "node:vm";

const { chromium } = await import("playwright");

const DIR = "appsscript";
const SHOTS = "/tmp/seuss-arcade-shots";

const tableSource = await fs.readFile(DIR + "/games.js", "utf8");
const sandbox = {};
vm.runInNewContext(tableSource, sandbox, { filename: DIR + "/games.js" });
const games = sandbox.SEUSS_GAMES;
if (!Array.isArray(games) || !games.length) throw new Error("games.js lists no games");

const includes = {};
async function readInclude(name) {
  if (!includes[name]) includes[name] = await fs.readFile(DIR + "/" + name + ".html", "utf8");
  return includes[name];
}

const publicGames = games.map(game => ({
  id: game.id,
  name: game.name,
  blurb: game.blurb,
  controls: game.controls
}));

async function renderFile(file, base) {
  let html = await fs.readFile(DIR + "/" + file + ".html", "utf8");
  const names = [...html.matchAll(/<\?!=\s*include\('([^']+)'\)\s*\?>/g)].map(match => match[1]);
  for (const name of names) {
    html = html.replace(new RegExp("<\\?!=\\s*include\\('" + name + "'\\)\\s*\\?>", "g"), await readInclude(name));
  }
  return html
    .replace(/<\?=\s*base\s*\?>/g, base)
    .replace(/<\?=\s*site\s*\?>/g, base)
    .replace(/<\?=\s*notice\s*\?>/g, "")
    .replace(/<\?!=\s*gamesJson\s*\?>/g, JSON.stringify(publicGames))
    .replace(/<\?!=\s*baseJson\s*\?>/g, JSON.stringify(base));
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    const id = url.searchParams.get("game") || "";
    const base = `http://127.0.0.1:${server.address().port}/`;
    let html;
    if (id) {
      const game = games.find(item => item.id === id);
      if (!game) { response.writeHead(404); response.end("No such game"); return; }
      html = await renderFile(game.file, base);
    } else {
      html = await renderFile("index", base);
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(html);
  } catch (error) {
    response.writeHead(500);
    response.end(String(error && error.stack ? error.stack : error));
  }
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

await fs.mkdir(SHOTS, { recursive: true });

const problems = [];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 880 } });
const page = await context.newPage();

page.on("pageerror", error => problems.push("page error: " + error.message));
page.on("console", message => {
  if (message.type() === "error") problems.push("console error: " + message.text());
});
page.on("request", request => {
  const url = request.url();
  if (!url.startsWith(origin) && !url.startsWith("data:") && !url.startsWith("blob:")) {
    problems.push("external request: " + url);
  }
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function painted() {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas) return true;
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let total = 0;
    for (let i = 0; i < data.length; i += 4) total += data[i] + data[i + 1] + data[i + 2];
    return total > 1000;
  });
}

async function press(key) {
  await page.keyboard.press(key);
  await page.waitForTimeout(140);
}

// Picker
await page.goto(origin + "/", { waitUntil: "load" });
await page.waitForTimeout(200);
const tiles = await page.locator("a.game").count();
assert(tiles === games.length, `picker shows ${tiles} cards, expected ${games.length}`);
const countText = await page.locator("#count").innerText();
assert(countText === String(games.length), "picker count is wrong: " + countText);
const bigGame = page.locator("a.big-game");
assert(await bigGame.count() === 1, "picker must show one separate big-game link");
const bigHref = await bigGame.getAttribute("href");
assert(bigHref === origin + "/?game=geometrydash", "big-game link is wrong: " + bigHref);
const bigText = await page.locator("section.big").textContent();
for (const [what, pattern] of [
  ["GitHub", /GitHub/],
  ["internet", /internet/i],
  ["Chrome or Edge", /Chrome or Edge/],
  ["510 MB", /510 MB/],
  ["no online play", /no online play/i]
]) {
  assert(pattern.test(bigText), "big-game section is missing " + what);
}
assert(await page.locator("#big-warn").count() === 1, "picker has no browser-support note for Geometry Dash");
assert(!(await page.locator("#big-warn").isVisible()), "big-game warning shows in a browser that supports WebAssembly JSPI");

// A browser without WebAssembly JSPI (for example Firefox or Safari) must see
// the warning before it opens Geometry Dash, and the local games must stay.
const noJspiContext = await browser.newContext({ viewport: { width: 1280, height: 880 } });
await noJspiContext.addInitScript(() => { delete WebAssembly.Suspending; });
const noJspi = await noJspiContext.newPage();
noJspi.on("pageerror", error => problems.push("no-JSPI page error: " + error.message));
await noJspi.goto(origin + "/", { waitUntil: "load" });
await noJspi.waitForTimeout(150);
const noJspiState = await noJspi.evaluate(() => ({
  supported: "Suspending" in WebAssembly,
  warning: document.getElementById("big-warn")?.hidden === false,
  text: document.getElementById("big-warn")?.textContent || ""
}));
assert(noJspiState.supported === false, "the test browser still reports WebAssembly JSPI after the stub");
assert(noJspiState.warning && /cannot run Geometry Dash/.test(noJspiState.text) && /Chrome or Edge/.test(noJspiState.text), "an unsupported browser does not see the Geometry Dash warning");
assert(await noJspi.locator("a.game").count() === games.length, "unsupported browser lost the local cards");
await noJspiContext.close();
console.log("browser support note: hidden in Chromium, shown without WebAssembly JSPI");

await page.screenshot({ path: SHOTS + "/picker.png", fullPage: true });
console.log("picker: " + tiles + " local cards + Geometry Dash link");

// Each game
for (const game of games) {
  const query = "?game=" + encodeURIComponent(game.id) + (game.id === "breakout" ? "&test=1" : "");
  await page.goto(origin + "/" + query, { waitUntil: "load" });
  await page.waitForTimeout(220);

  const overlay = page.locator("#overlay");
  if (await overlay.isVisible()) {
    const button = page.locator("#ovBtn");
    if (await button.isVisible()) await button.click();
    else await overlay.evaluate(node => { node.hidden = true; });
    await page.waitForTimeout(180);
  }

  if (game.id === "snake") {
    await press("ArrowRight");
    await press("ArrowDown");
  } else if (game.id === "breakout") {
    await page.locator("#board").click({ position: { x: 380, y: 430 } });
    const cleared = await page.evaluate(async () => {
      window.__breakoutTest.clear();
      await new Promise(resolve => setTimeout(resolve, 900));
      return window.__breakoutTest.state();
    });
    assert(cleared.level === 2, "breakout: a cleared level did not advance (state " + cleared.state + ", level " + cleared.level + ")");
  } else if (game.id === "blocks") {
    await press("ArrowLeft");
    await press("Space");
  } else if (game.id === "merge") {
    await press("ArrowLeft");
    await press("ArrowUp");
    const moves = Number(await page.locator("#board").getAttribute("data-moves"));
    assert(moves > 0, "merge: the arrow keys did not move a tile");
  } else if (game.id === "flap") {
    await page.locator("#board").click();
  } else if (game.id === "pong") {
    await page.mouse.move(400, 300);
  } else if (game.id === "mines") {
    await page.locator(".cell").first().click();
  }

  await page.waitForTimeout(420);
  const surface = await painted();
  assert(surface, game.id + ": the game surface is blank");

  if (game.id === "mines") {
    const open = await page.locator(".cell.open").count();
    assert(open > 0, "mines: no square opened");
  }

  const frame = page.locator("#board").first();
  if (await frame.count()) {
    const box = await frame.boundingBox();
    assert(box && box.width > 200 && box.height > 150, game.id + ": the board is too small");
    const fits = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      if (!canvas) return true;
      const rect = canvas.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth + 1 && rect.top >= 0 && rect.bottom <= window.innerHeight + 1;
    });
    assert(fits, game.id + ": the board does not fit the window");
  }

  await page.screenshot({ path: SHOTS + "/" + game.id + ".png" });
  console.log(game.id + ": plays");
}

// Phone layout for one canvas game and the picker.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const mobile = await phone.newPage();
mobile.on("pageerror", error => problems.push("phone page error: " + error.message));
await mobile.goto(origin + "/", { waitUntil: "load" });
await mobile.waitForTimeout(200);
const mobileCards = await mobile.locator("a.game").count();
assert(mobileCards === games.length, "phone picker lost a card");
assert(await mobile.locator("a.big-game").isVisible(), "phone picker lost the big-game link");
await mobile.screenshot({ path: SHOTS + "/phone-picker.png", fullPage: true });
await mobile.goto(origin + "/?game=snake", { waitUntil: "load" });
await mobile.waitForTimeout(250);
const startButton = mobile.locator("#ovBtn");
if (await startButton.isVisible()) await startButton.click();
await mobile.waitForTimeout(300);
const phoneBox = await mobile.locator("#board").boundingBox();
assert(phoneBox && phoneBox.x >= 0 && phoneBox.x + phoneBox.width <= 391, "phone: the board is wider than the screen");
assert(phoneBox && phoneBox.y + phoneBox.height <= 845, "phone: the board is taller than the screen");
const pad = await mobile.locator(".touch button").first().isVisible();
assert(pad, "phone: the direction pad is hidden");
await mobile.screenshot({ path: SHOTS + "/phone-snake.png" });
console.log("phone: board " + Math.round(phoneBox.width) + "x" + Math.round(phoneBox.height) + " with touch pad");

await browser.close();
server.close();

if (problems.length) {
  for (const problem of problems) console.error("APPS SCRIPT TEST FAILED:", problem);
  process.exitCode = 1;
} else {
  console.log("Apps Script arcade: " + games.length + " games play in Chromium. Screenshots: " + SHOTS);
}
