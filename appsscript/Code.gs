/**
 * Seuss Games for Google Apps Script.
 *
 * The games themselves stay on the Firebase host. Apps Script cannot serve the
 * proxy worker or the game files, so this web app only picks a game and frames
 * its page from https://seuss-search-app.web.app. Open a game that needs its own
 * tab with the "Open in a full tab" link, because a frame cannot give it one.
 */
var SITE = "https://seuss-search-app.web.app";

// [id for ?id=, display name, path under /games/, needs a full tab]
var GAMES = [
  ["gamble-with-your-friends", "Gamble With Your Friends", "gamble-with-your-friends/index.html", false],
  ["plants-vs-zombies-ds", "Plants vs. Zombies (DS)", "plants-vs-zombies-ds/index.html", false],
  ["mario-kart-64", "Mario Kart 64", "mario-kart-64/index.html", false],
  ["zelda-oot", "The Legend of Zelda: Ocarina of Time", "zelda-oot/index.html", false],
  ["tomb-of-the-mask", "Tomb of the Mask", "tomb-of-the-mask/index.html", false],
  ["paper-mario-ttyd", "Paper Mario: The Thousand-Year Door", "paper-mario-ttyd/index.html", true],
  ["webcompiled", "WebCompiled (Mario Kart Wii)", "webcompiled/index.html", false],
  ["eaglercraft-26-2", "Eaglercraft 26.2", "eaglercraft-26-2/index.html", false],
  ["beamng-drive", "BeamNG.drive (Browser Port)", "beamng/index.html", false],
  ["toby-web", "Toby Web (Undertale & Deltarune)", "toby/index.html", false],
  ["centipede-arcade", "Centipede (Arcade)", "centipede-arcade/index.html", false],
  ["karlson", "Karlson (Web Port)", "karlson/index.html", false],
  ["happy-sheepies", "Happy Sheepies", "happy-sheepies/index.html", false],
  ["sonic-exe", "Sonic.EXE", "sonic-exe/index.html", false],
  ["slender", "Slender: The Eight Pages", "slender/index.html", false],
  ["tattletail", "Tattletail", "tattletail/index.html", false],
  ["jelly-drift", "Jelly Drift", "jelly-drift/index.html", false],
  ["deltatraveler", "DELTATRAVELER (Web Port)", "deltatraveler/index.html", false],
  ["thats-not-my-neighbor", "That's Not My Neighbor (Web Port)", "thats-not-my-neighbor/index.html", false],
  ["donottakethiscathome", "Do Not Take This Cat Home (Web Port)", "donottakethiscathome/index.html", false],
  ["amanda-the-adventurer", "Amanda the Adventurer", "amanda-the-adventurer/index.html", false],
  ["fears-to-fathom", "Fears to Fathom: Home Alone", "fears-to-fathom/index.html", false],
  ["getting-over-it", "Getting Over It with Bennett Foddy", "getting-over-it/index.html", false],
  ["dead-plate", "Dead Plate (Web Port)", "dead-plate/index.html", false],
  ["undertale-yellow", "Undertale Yellow (Web Port)", "undertale-yellow/index.html", false],
  ["dispatch", "Dispatch", "dispatch/index.html", false],
  ["gta2-browser", "GTA 2 (Browser Port)", "gta2/index.html", false],
  ["grand-v", "Grand-V (GTA V Web)", "grand-v/index.html", true],
  ["horizon", "Minecraft 26.3 Rust (Horizon)", "horizon/index.html", true],
  ["gow-sparta", "God of War: Ghost of Sparta", "gow-sparta/index.html", true],
  ["rocket-legue", "Rocket League", "rocket-legue/index.html", true],
  ["sm64", "Super Mario 64 JS", "sm64/start.html", false],
  ["meowdoku", "Meowdoku", "meowdoku/index.html", false],
  ["stardew-valley", "Stardew Valley", "stardew-valley/index.html", false],
  ["polytrack", "PolyTrack", "polytrack/index.html", false],
  ["gang-beasts", "Gang Beasts (Single-File Port)", "gang-beasts/index.html", false],
  ["worldbox", "WorldBox", "worldbox/index.html", false],
  ["mechachameleon", "Meccha Chameleon", "mechachameleon/index.html", false],
  ["clustertruck", "Clustertruck (not available)", "unavailable/index.html?game=clustertruck", false],
  ["how-to-fish", "How To Fish (not available)", "unavailable/index.html?game=how-to-fish", false],
  ["web-dashers", "Web Dashers", "web-dashers/index.html", false],
  ["lmrip", "Luigi's Mansion (Web)", "lmrip/index.html", true],
  ["half-life-2", "Half-Life 2 Web Port", "half-life-2/index.html", false],
  ["portal-1", "Portal 1 Web Port", "portal-1/index.html", true],
  ["granny3", "Granny 3 Web Port", "granny3/index.html", false],
  ["fnash2", "Five Nights at Shrek's Hotel 2", "fnash2/index.html", false],
  ["hollowknight", "Hollow Knight Webport", "hollow-knight/index.html", false],
  ["fish", "FISH (Unity web port)", "fish/index.html", false]
];

function doGet(event) {
  var wanted = event && event.parameter ? String(event.parameter.id || "") : "";
  var picked = null;
  var list = [];
  var index;

  for (index = 0; index < GAMES.length; index++) {
    var entry = GAMES[index];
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
