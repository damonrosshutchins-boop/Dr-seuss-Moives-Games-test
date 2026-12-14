// The Google Apps Script page must list every local game. library.js is the
// only catalogue, so this module turns it into the table that appsscript/games.js
// ships. A new local game then reaches the Google page without a hand copy.
import fs from "node:fs/promises";
import vm from "node:vm";

export const LIBRARY_FILE = "library.js";
export const GAMES_FILE = "appsscript/games.js";
// A game served from this site starts its URL with this prefix.
const GAMES_PREFIX = "./games/";

export function entriesFromLibrary(source) {
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { filename: LIBRARY_FILE });
  const entries = sandbox.window.SEUSS_LIBRARY;
  if (!Array.isArray(entries)) throw new Error("library.js did not set window.SEUSS_LIBRARY");
  return entries;
}

export async function readLibrary() {
  return entriesFromLibrary(await fs.readFile(LIBRARY_FILE, "utf8"));
}

// Local games are the ones this site serves from ./games/. A game that needs
// its own tab is marked newTab or needsIsolation in the catalogue; the Google
// page shows those with a "full tab" note because a frame cannot give it one.
export function localGames(entries) {
  const games = [];
  const ids = new Set();
  for (const entry of entries) {
    if (!entry || entry.kind !== "game") continue;
    const url = String(entry.url || "");
    // A game played from the Worker keeps its launcher page on this site, so
    // the Google page still frames the same-site copy through appsscriptPage.
    const explicit = String(entry.appsscriptPage || "");
    if (!url.startsWith(GAMES_PREFIX) && !explicit) {
      // A game marked local belongs to this site, so a URL elsewhere would be
      // left off the Google page without a word. Fail rather than drop it.
      if (entry.local === true) {
        throw new Error("library.js marks " + entry.id + " local, but its url is not under " + GAMES_PREFIX);
      }
      continue;
    }
    const game = {
      id: String(entry.id || ""),
      name: String(entry.name || ""),
      path: explicit || url.slice(GAMES_PREFIX.length),
      fullTab: Boolean(entry.newTab || entry.needsIsolation)
    };
    if (!game.id || !game.name || !game.path) {
      throw new Error("library.js has a local game without an id, name or path");
    }
    if (ids.has(game.id)) throw new Error("library.js repeats the game id " + game.id);
    ids.add(game.id);
    games.push(game);
  }
  if (!games.length) throw new Error("library.js lists no local games");
  return games;
}

export function renderGamesFile(games) {
  const rows = games.map(game =>
    "  [" + JSON.stringify(game.id) + ", " + JSON.stringify(game.name) + ", "
      + JSON.stringify(game.path) + ", " + game.fullTab + "]"
  );
  return [
    "/**",
    " * Generated from library.js by scripts/build-appsscript-games.mjs.",
    " * Do not edit by hand: run `npm run build:appsscript-games` after a",
    " * catalogue change, then push the result with clasp.",
    " * [id for ?id=, display name, path under /games/, needs a full tab]",
    " */",
    "var SEUSS_GAMES = [",
    rows.join(",\n"),
    "];",
    ""
  ].join("\n");
}

export async function expectedGamesFile() {
  return renderGamesFile(localGames(await readLibrary()));
}
