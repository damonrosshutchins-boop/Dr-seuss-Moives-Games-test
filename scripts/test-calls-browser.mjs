// Browser regression checks for the Seuss Calls member card, friends and
// private messages. The local server runs the real room module and the real
// calls.js over the same /calls/ws route the Worker uses, so this covers the
// client wiring that the protocol tests cannot.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GATE_HASH = (await readFile(join(root, "gate.js"), "utf8"))
  .match(/PASSWORD_HASH = "([0-9a-f]{64})"/)?.[1];
assert.ok(GATE_HASH, "the Calls browser test needs the gate digest");

const PASSWORD = "calls-browser-password";
const suffix = String(Date.now()).slice(-5);
const ADA = "CardAda" + suffix;
const BO = "CardBo" + suffix;
const DESCRIPTION = "Loves green eggs and ham.";
const FIRST_DM = "Hello from Bo, privately.";
const REPLY_DM = "Hi Bo, got it.";

const child = spawn(process.execPath, ["server.mjs"], {
  cwd: root,
  env: { ...process.env, PORT: "0", HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"]
});
let log = "";
let serverError = "";
child.stdout.setEncoding("utf8");
child.stderr.setEncoding("utf8");
child.stdout.on("data", chunk => { log += chunk; });
child.stderr.on("data", chunk => { serverError += chunk; });

const port = await new Promise((done, fail) => {
  const timer = setTimeout(() => fail(new Error("Local server did not report its port.\n" + log + serverError)), 20000);
  child.stdout.on("data", () => {
    const match = log.match(/listening on 127\.0\.0\.1:(\d+)/);
    if (!match) return;
    clearTimeout(timer);
    done(Number(match[1]));
  });
  child.once("exit", code => fail(new Error("Local server exited early (" + code + ").\n" + log + serverError)));
});
const BASE = "http://127.0.0.1:" + port + "/#library";

let browser;
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
  const errors = [];

  async function makePage(label) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(hash => localStorage.setItem("seussGate", hash), GATE_HASH);
    const page = await context.newPage();
    page.on("pageerror", error => {
      // The gate seed also runs in the cloak's sandboxed blob frame, which has
      // no storage access; that noise is unrelated to Calls.
      if (error.message.includes("sandboxed and lacks the 'allow-same-origin' flag")) return;
      errors.push(label + ": " + error.message);
    });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.click("#callsOpen");
    await page.waitForSelector("#callsNameGate:not(.hidden)", { timeout: 15000 });
    await page.fill("#callsNameInput", label);
    await page.fill("#callsPasswordInput", PASSWORD);
    await page.click("#callsGateSubmit");
    await page.waitForFunction(name => {
      const me = document.getElementById("callsMeName");
      return me && me.textContent === name;
    }, label, { timeout: 20000 });
    return page;
  }

  const ada = await makePage(ADA);
  const bo = await makePage(BO);

  // The profile editor stores the description, and another member sees it on
  // the card that opens from the member list.
  await ada.click("#callsProfile");
  await ada.waitForSelector("#callsProfileDialog:not(.hidden)");
  await ada.fill("#callsDescriptionInput", DESCRIPTION);
  await ada.click("#callsProfileSave");
  await ada.waitForFunction(() => document.getElementById("callsProfileDialog").classList.contains("hidden"));

  await bo.waitForFunction(name => {
    return [...document.querySelectorAll("#callsMemberList .calls-member")].some(row => row.textContent.includes(name));
  }, ADA, { timeout: 15000 });
  await bo.locator("#callsMemberList .calls-member", { hasText: ADA }).click();
  await bo.waitForSelector("#callsUserDialog:not(.hidden)");
  assert.equal((await bo.textContent("#callsUserDescription")).trim(), DESCRIPTION, "the card shows the description");

  // A friend request must be accepted from the member panel.
  await bo.click("#callsUserFriend");
  await bo.waitForFunction(() => document.getElementById("callsUserFriend").textContent.includes("Request sent"));
  await ada.waitForSelector("#callsFriendRequests:not(.hidden)", { timeout: 15000 });
  await ada.click("#callsFriendRequests");
  await ada.waitForSelector("#callsFriendDialog:not(.hidden)");
  assert.match(await ada.textContent("#callsFriendList"), new RegExp(BO), "the request names the sender");
  await ada.locator("#callsFriendList .calls-friend-accept").click();
  await ada.waitForSelector("#callsFriendRequests", { state: "hidden", timeout: 15000 });
  await bo.waitForFunction(() => document.getElementById("callsUserFriend").textContent.includes("Friends"));
  await ada.click("#callsFriendClose");

  // Both sides read and write the same stored conversation.
  await bo.click("#callsUserMessage");
  await bo.waitForSelector("#callsDmDialog:not(.hidden)");
  await bo.fill("#callsDmInput", FIRST_DM);
  await bo.click("#callsDmSend");
  await bo.waitForFunction(text => document.getElementById("callsDmMessages").textContent.includes(text), FIRST_DM);

  await ada.locator("#callsMemberList .calls-member", { hasText: BO }).click();
  await ada.waitForSelector("#callsUserDialog:not(.hidden)");
  await ada.click("#callsUserMessage");
  await ada.waitForSelector("#callsDmDialog:not(.hidden)");
  await ada.waitForFunction(text => document.getElementById("callsDmMessages").textContent.includes(text), FIRST_DM, { timeout: 15000 });
  await ada.fill("#callsDmInput", REPLY_DM);
  await ada.click("#callsDmSend");
  await bo.waitForFunction(text => document.getElementById("callsDmMessages").textContent.includes(text), REPLY_DM, { timeout: 15000 });

  // Ending the session must unmount the private text, not just hide the panel.
  await ada.fill("#callsDmInput", "a draft that must not survive sign-out");
  await ada.evaluate(() => document.getElementById("callsSignOut").click());
  await ada.waitForSelector("#callsNameGate:not(.hidden)", { state: "attached", timeout: 10000 });
  const signedOut = await ada.evaluate(() => ({
    dmHidden: document.getElementById("callsDmDialog").classList.contains("hidden"),
    dmText: document.getElementById("callsDmMessages").textContent,
    dmDraft: document.getElementById("callsDmInput").value,
    notice: document.getElementById("callsNoticeText").textContent,
    cardHidden: document.getElementById("callsUserDialog").classList.contains("hidden"),
    requestsHidden: document.getElementById("callsFriendRequests").hidden
  }));
  assert.equal(signedOut.dmHidden, true, "sign-out hides the DM dialog");
  assert.equal(signedOut.dmText, "", "sign-out clears private text from the DOM");
  assert.equal(signedOut.dmDraft, "", "sign-out clears an unsent private draft");
  assert.equal(signedOut.notice, "", "sign-out clears the overlay notice");
  assert.equal(signedOut.cardHidden, true, "sign-out hides the member card");
  assert.equal(signedOut.requestsHidden, true, "sign-out clears the friend request badge");

  assert.deepEqual(errors, [], "no page errors during the flow");
  console.log("Calls profile, friends and DM browser checks passed.");
} finally {
  await browser?.close();
  child.kill();
}
