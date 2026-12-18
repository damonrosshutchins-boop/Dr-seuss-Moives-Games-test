// Checks the Google Apps Script arcade without a browser: the game table, its
// files, the picker's template tokens, and the rule that every game page is
// self-contained local code with no request to another site.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import vm from "node:vm";

const DIR = "appsscript";
const errors = [];

// Geometry Dash is the one big web port. Apps Script cannot hold its 843 MB
// repository, so the project ships only the official loader page, unchanged,
// and that page streams the game data from the official GitHub copy pinned by
// upstream. These values pin the exact upstream file this project serves.
const BIG_GAME = {
  file: "geometry-dash.html",
  name: "geometry-dash",
  bytes: 83052,
  sha256: "2b42b8c472c7f8da7cfe7637eb4e1251c841852e2012378d971b473046ce6034",
  upstream: "web-ports/geometry-dash@eeb12c1d265446e5683cd60a86e4cb1e274ec591"
};

const tableSource = await fs.readFile(DIR + "/games.js", "utf8");
let games = [];
try {
  const sandbox = {};
  vm.runInNewContext(tableSource, sandbox, { filename: DIR + "/games.js" });
  games = sandbox.SEUSS_GAMES;
} catch (error) {
  errors.push("games.js does not parse: " + error.message);
}

if (!Array.isArray(games) || games.length < 5) {
  errors.push("games.js must list at least 5 games");
} else {
  const ids = new Set();
  const files = new Set();
  for (const game of games) {
    if (!game || typeof game.id !== "string" || !game.id) { errors.push("A game has no id"); continue; }
    if (!/^[a-z0-9-]+$/.test(game.id)) errors.push(game.id + ": id must be lowercase letters, digits and dashes");
    if (ids.has(game.id)) errors.push(game.id + ": id is used twice");
    ids.add(game.id);
    if (typeof game.name !== "string" || !game.name) errors.push(game.id + ": name is missing");
    if (typeof game.blurb !== "string" || !game.blurb) errors.push(game.id + ": blurb is missing");
    if (typeof game.controls !== "string" || !game.controls) errors.push(game.id + ": controls are missing");
    if (typeof game.file !== "string" || !/^game-[a-z0-9-]+$/.test(game.file)) {
      errors.push(game.id + ": file must look like game-<id>");
      continue;
    }
    if (files.has(game.file)) errors.push(game.id + ": file is used twice");
    files.add(game.file);
  }

  const shipped = (await fs.readdir(DIR)).filter(name => /^game-.*\.html$/.test(name));
  for (const file of files) {
    if (!shipped.includes(file + ".html")) errors.push("A listed game file is missing: " + DIR + "/" + file + ".html");
  }
  for (const file of shipped) {
    const base = file.replace(/\.html$/, "");
    if (!files.has(base)) errors.push(DIR + "/" + file + " is not listed in games.js");
  }

  for (const game of games) {
    if (typeof game.file !== "string") continue;
    let html;
    try {
      html = await fs.readFile(DIR + "/" + game.file + ".html", "utf8");
    } catch (error) {
      continue;
    }
    if (html.length < 1200) errors.push(game.id + ": the game page is too small to be a game");
    if (!/<\?!=\s*include\('shared'\)\s*\?>/.test(html)) errors.push(game.id + ": the page does not include shared.html");
    if (!/<canvas\b|id="board"/.test(html)) errors.push(game.id + ": the page has no game surface");
    if (/<iframe\b/i.test(html)) errors.push(game.id + ": the page uses an iframe");
    if (/\b(?:src|href)\s*=\s*["']https?:\/\//i.test(html)) errors.push(game.id + ": the page loads another site");
    if (/\burl\(\s*["']?https?:\/\//i.test(html)) errors.push(game.id + ": the page loads a remote style asset");
    const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
    for (const script of scripts) {
      if (!script[1].trim()) continue;
      if (/https?:\/\//i.test(script[1])) errors.push(game.id + ": an inline script names another site");
      try { new Function(script[1]); }
      catch (error) { errors.push(game.id + ": an inline script does not parse: " + error.message); }
    }
  }
}

const index = await fs.readFile(DIR + "/index.html", "utf8");
for (const token of ["<?!= gamesJson ?>", "<?!= baseJson ?>", "<?= base ?>", "<?= site ?>", "<?= notice ?>"]) {
  if (!index.includes(token)) errors.push("appsscript/index.html lost the token " + token);
}
if (/<iframe\b/i.test(index)) errors.push("appsscript/index.html uses an iframe");
const indexScripts = [...index.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
for (const script of indexScripts) {
  const source = script[1].replace(/<\?!=[\s\S]*?\?>/g, "null").replace(/<\?=[\s\S]*?\?>/g, '""');
  if (!source.trim()) continue;
  try { new Function(source); }
  catch (error) { errors.push("appsscript/index.html inline script does not parse: " + error.message); }
}

const code = await fs.readFile(DIR + "/Code.gs", "utf8");
try { new Function(code); }
catch (error) { errors.push("appsscript/Code.gs does not parse: " + error.message); }

// Route check: run Code.gs against a small Apps Script stub so the big game is
// served as a raw file, while the seven local games and the picker keep using
// templates. This catches a route that silently falls through to the picker.
if (!/\bgeometrydash\b/.test(code)) errors.push("appsscript/Code.gs has no geometrydash route");
try {
  const calls = [];
  const stub = {
    SEUSS_GAMES: games,
    ScriptApp: { getService: () => ({ getUrl: () => "https://script.google.com/macros/s/TEST/exec" }) },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: "ALLOWALL" },
      createHtmlOutputFromFile(name) {
        const call = { kind: "file", name, html: "<p>stub</p>" };
        calls.push(call);
        return {
          getContent: () => call.html,
          setTitle(title) { call.title = title; return this; },
          setXFrameOptionsMode(mode) { call.frame = mode; return this; }
        };
      },
      createTemplateFromFile(name) {
        const call = { kind: "template", name, template: {} };
        calls.push(call);
        const template = call.template;
        template.evaluate = () => ({
          setTitle(title) { call.title = title; return this; },
          setXFrameOptionsMode(mode) { call.frame = mode; return this; }
        });
        return template;
      }
    }
  };
  try {
    vm.runInNewContext(tableSource + "\n" + code, stub, { filename: DIR + "/Code.gs" });
  } catch (error) {
    errors.push("appsscript/Code.gs does not run in the Apps Script stub: " + error.message);
  }
  if (typeof stub.doGet === "function") {
    for (const alias of ["geometrydash", "geometry-dash", "gd"]) {
      calls.length = 0;
      stub.doGet({ parameter: { game: alias } });
      const call = calls[calls.length - 1];
      if (!call || call.kind !== "file" || call.name !== BIG_GAME.name) {
        errors.push("Code.gs does not serve ?game=" + alias + " with createHtmlOutputFromFile('" + BIG_GAME.name + "')");
      } else {
        if (!/Geometry Dash/.test(call.title || "")) errors.push("Code.gs title for ?game=" + alias + " does not name Geometry Dash");
        if (call.frame !== "ALLOWALL") errors.push("Code.gs does not allow framing ?game=" + alias);
      }
    }
    // Object key names must not be treated as games: an unknown id, including
    // "constructor" and "__proto__", has to fall through to the picker notice.
    for (const unknown of ["constructor", "__proto__", "toString", "hasOwnProperty", "geometry"]) {
      calls.length = 0;
      stub.doGet({ parameter: { game: unknown } });
      const fallback = calls[calls.length - 1];
      if (!fallback || fallback.kind !== "template" || fallback.name !== "index") {
        errors.push("Code.gs does not show the picker for unknown ?game=" + unknown);
      } else if (!/no game called/.test(fallback.template.notice || "")) {
        errors.push("Code.gs unknown ?game=" + unknown + " has no notice");
      }
    }
    calls.length = 0;
    stub.doGet({ parameter: { game: "snake" } });
    const local = calls[calls.length - 1];
    if (!local || local.kind !== "template" || local.name !== "game-snake") {
      errors.push("Code.gs no longer routes ?game=snake to the local game template");
    }
    calls.length = 0;
    stub.doGet({ parameter: {} });
    const picker = calls[calls.length - 1];
    if (!picker || picker.kind !== "template" || picker.name !== "index") {
      errors.push("Code.gs no longer routes the bare URL to the picker");
    } else {
      try {
        const shown = JSON.parse(picker.template.gamesJson);
        if (!Array.isArray(shown) || shown.length !== games.length) errors.push("Code.gs picker data does not match the local game table");
      } catch (error) {
        errors.push("Code.gs picker gamesJson is not valid JSON: " + error.message);
      }
    }
  }
} catch (error) {
  errors.push("Code.gs route check failed: " + error.message);
}
if (!/function doGet\s*\(/.test(code)) errors.push("appsscript/Code.gs has no doGet");
if (!/function include\s*\(/.test(code)) errors.push("appsscript/Code.gs has no include helper");
if (/<iframe\b/i.test(code)) errors.push("appsscript/Code.gs builds an iframe");
if (/SITE\s*\+\s*["']\/games\//.test(code)) errors.push("appsscript/Code.gs still frames the site's game pages");

// The big-game link on the picker: separate from the seven local cards, built
// from the base token, and clear about the download and browser it needs.
if (!/href="<\?=\s*base\s*\?>\?game=geometrydash"/.test(index)) {
  errors.push("appsscript/index.html has no link to ?game=geometrydash built from the base token");
}
if (!/class="big-game"/.test(index)) errors.push("appsscript/index.html has no big-game card");
const bigSection = index.match(/<section[^>]*class="big"[\s\S]*?<\/section>/);
if (!bigSection) {
  errors.push("appsscript/index.html has no big-game section");
} else {
  for (const [what, pattern] of [
    ["the official GitHub copy", /official GitHub copy/],
    ["internet", /internet/i],
    ["Chrome or Edge", /Chrome or Edge/],
    ["about 510 MB", /510 MB/],
    ["no online play", /no online play/i]
  ]) {
    if (!pattern.test(bigSection[0])) errors.push("appsscript/index.html big-game section is missing its note about " + what);
  }
}
if (!/id="big-warn"[^>]*\bhidden\b/.test(index)) {
  errors.push("appsscript/index.html has no hidden browser-support note for Geometry Dash");
} else if (!/WebAssembly/.test(index) || !/Suspending/.test(index)) {
  errors.push("appsscript/index.html does not check WebAssembly JSPI support for Geometry Dash");
}

// Sharing: the web app must stay open to anyone, without a Google sign-in, so
// the same link works on a friend's computer.
let manifest = null;
try {
  manifest = JSON.parse(await fs.readFile(DIR + "/appsscript.json", "utf8"));
} catch (error) {
  errors.push("appsscript/appsscript.json does not parse: " + error.message);
}
if (manifest) {
  const webapp = manifest.webapp || {};
  if (webapp.access !== "ANYONE_ANONYMOUS") {
    errors.push("appsscript/appsscript.json must keep webapp.access as ANYONE_ANONYMOUS so a shared link opens without a Google sign-in");
  }
  if (webapp.executeAs !== "USER_DEPLOYING") {
    errors.push("appsscript/appsscript.json must keep webapp.executeAs as USER_DEPLOYING");
  }
}

// The big game file itself: byte-exact upstream loader, kept apart from the
// local game table, with no iframe of its own.
let loader = null;
try {
  const buffer = await fs.readFile(DIR + "/" + BIG_GAME.file);
  loader = buffer.toString("utf8");
  if (buffer.length !== BIG_GAME.bytes) {
    errors.push(BIG_GAME.file + " is " + buffer.length + " bytes; expected the upstream " + BIG_GAME.bytes);
  }
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  if (hash !== BIG_GAME.sha256) {
    errors.push(BIG_GAME.file + " does not match the upstream SHA-256 (got " + hash + ")");
  }
} catch (error) {
  errors.push("The Geometry Dash loader page is missing: " + DIR + "/" + BIG_GAME.file);
}
if (loader) {
  if (!loader.includes(BIG_GAME.upstream)) errors.push(BIG_GAME.file + " does not name the pinned upstream files " + BIG_GAME.upstream);
  if (/<iframe\b/i.test(loader)) errors.push(BIG_GAME.file + " uses an iframe");
}
if (games.some(game => game && game.file === BIG_GAME.name)) {
  errors.push("games.js lists the big game; it must stay separate from the local game table");
}

const shared = await fs.readFile(DIR + "/shared.html", "utf8");
if (/<iframe\b/i.test(shared)) errors.push("appsscript/shared.html uses an iframe");
if (/\b(?:src|href)\s*=\s*["']https?:\/\//i.test(shared)) errors.push("appsscript/shared.html loads another site");
if (/@import\s+url\(\s*["']?https?:/i.test(shared)) errors.push("appsscript/shared.html imports a remote stylesheet");

if (errors.length) {
  for (const error of errors) console.error("APPS SCRIPT CHECK FAILED:", error);
  process.exitCode = 1;
} else {
  console.log("Apps Script arcade: " + games.length + " local games, all files present, no external game code.");
}
