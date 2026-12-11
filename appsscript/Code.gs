/**
 * Seuss Games for Google Apps Script.
 *
 * The games themselves stay on the Firebase host. Apps Script cannot serve the
 * proxy worker or the game files, so this web app only picks a game and frames
 * its page from https://seuss-search-app.web.app. Open a game that needs its own
 * tab with the "Open in a full tab" link, because a frame cannot give it one.
 */
var SITE = "https://seuss-search-app.web.app";

// The game table is games.js, generated from library.js by
// scripts/build-appsscript-games.mjs. Do not copy the catalogue into this file:
// a generated table cannot lose a new game to a hand edit.

function doGet(event) {
  var wanted = event && event.parameter ? String(event.parameter.id || "") : "";
  var picked = null;
  var list = [];
  var index;

  for (index = 0; index < SEUSS_GAMES.length; index++) {
    var entry = SEUSS_GAMES[index];
    var item = {
      id: entry[0],
      name: entry[1],
      url: SITE + "/games/" + entry[2],
      fullTab: entry[3]
    };
    list.push(item);
    if (wanted && entry[0] === wanted) picked = item;
  }

  var template = HtmlService.createTemplateFromFile("index");
  template.games = list;
  template.selected = picked;
  template.site = SITE;
  // The page runs on a googleusercontent.com frame, so a relative ?id= link
  // would resolve against that host. Build every link from this deployment.
  template.base = ScriptApp.getService().getUrl() || SITE;

  var title = picked ? picked.name + " · Seuss Games" : "Seuss Games";
  return template.evaluate()
    .setTitle(title)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
