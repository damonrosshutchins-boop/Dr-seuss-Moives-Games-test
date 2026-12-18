/**
 * Seuss Arcade for Google Apps Script.
 *
 * Seven small games are local HTML files in this project. The web app serves
 * those files itself, so they play from code that ships with the project: there
 * is no iframe around another site and no external game host. Apps Script limits
 * a project to 50 MB, so the large N64, GameCube and Unity games stay on the
 * site that hosts them, and the game list links there.
 *
 * Geometry Dash is one big web port. Its repository is 843 MB and cannot fit in
 * Apps Script, so the project holds only the official loader page,
 * geometry-dash.html, byte for byte. That page streams the game data from the
 * official GitHub copy. It needs internet and a current Chrome or Edge.
 */
var SITE = "https://seuss-search-app.web.app";

// The game table is games.js. A game's file is named in the table, so a
// missing file is a visible check failure from scripts/check-appsscript-games.mjs
// rather than a broken link on the page.

// Big web ports are separate from the local game table: each one is a single
// upstream loader page, served unchanged with createHtmlOutputFromFile. Each
// entry lists its ?game= id, its aliases and the HtmlService file name. It is
// a list, not an object keyed by id, so names like "constructor" or "__proto__"
// cannot match an inherited property.
var BIG_GAMES = [
  {
    id: "geometrydash",
    aliases: ["geometry-dash", "gd"],
    file: "geometry-dash",
    name: "Geometry Dash"
  }
];

function doGet(event) {
  var params = (event && event.parameter) || {};
  var wanted = String(params.game || params.id || "").toLowerCase();
  var big = bigGame(wanted);
  var game = findGame(wanted);
  var base = baseUrl();

  if (big) {
    return HtmlService.createHtmlOutputFromFile(big.file)
      .setTitle(big.name + " · Seuss Arcade")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  if (game) {
    var template = HtmlService.createTemplateFromFile(game.file);
    template.base = base;
    return template.evaluate()
      .setTitle(game.name + " · Seuss Arcade")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  var page = HtmlService.createTemplateFromFile("index");
  page.gamesJson = JSON.stringify(publicGames());
  page.baseJson = JSON.stringify(base);
  page.base = base;
  page.site = SITE;
  page.notice = wanted ? "There is no game called “" + wanted + "”. Pick one below." : "";
  return page.evaluate()
    .setTitle("Seuss Arcade")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function baseUrl() {
  // The page runs on a googleusercontent.com frame, so every link needs the
  // full deployment address rather than a relative path.
  try {
    return ScriptApp.getService().getUrl() || SITE;
  } catch (error) {
    return SITE;
  }
}

function bigGame(id) {
  if (!id) return null;
  for (var i = 0; i < BIG_GAMES.length; i++) {
    var entry = BIG_GAMES[i];
    if (entry.id === id || entry.aliases.indexOf(id) !== -1) return entry;
  }
  return null;
}

function findGame(id) {
  if (!id) return null;
  for (var i = 0; i < SEUSS_GAMES.length; i++) {
    if (SEUSS_GAMES[i].id === id) return SEUSS_GAMES[i];
  }
  return null;
}

function publicGames() {
  var list = [];
  for (var i = 0; i < SEUSS_GAMES.length; i++) {
    var game = SEUSS_GAMES[i];
    list.push({
      id: game.id,
      name: game.name,
      blurb: game.blurb,
      controls: game.controls
    });
  }
  return list;
}
