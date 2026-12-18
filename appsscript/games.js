/**
 * The games this Google Apps Script project serves itself.
 *
 * Each entry names one HTML file beside this table: `file` without the .html
 * suffix. The file is what the web app serves at ?game=<id>. scripts/
 * check-appsscript-games.mjs fails when a listed file is missing, when a
 * game-*.html file is not listed, or when a game page reaches another site.
 *
 * This file used to hold the site's whole catalogue; it now holds only the
 * games that this project serves itself, so clasp overwrites the old table.
 *
 * The order here is the order of the cards on the page.
 */
var SEUSS_GAMES = [
  {
    id: "snake",
    file: "game-snake",
    name: "Snake",
    blurb: "Eat the seeds, grow longer, and stay off your own tail.",
    controls: "Arrow keys or WASD · swipe"
  },
  {
    id: "breakout",
    file: "game-breakout",
    name: "Brick Breaker",
    blurb: "Clear the wall with a paddle, a ball and three lives.",
    controls: "Mouse or arrows · space to launch"
  },
  {
    id: "blocks",
    file: "game-blocks",
    name: "Block Drop",
    blurb: "Stack the falling blocks and clear a full line.",
    controls: "Arrows · space to drop"
  },
  {
    id: "merge",
    file: "game-merge",
    name: "2048",
    blurb: "Slide the tiles and join equal numbers to reach 2048.",
    controls: "Arrow keys or swipe"
  },
  {
    id: "flap",
    file: "game-flap",
    name: "Flap Hop",
    blurb: "Tap to flap through the gaps. One touch ends the run.",
    controls: "Space, ↑ or tap"
  },
  {
    id: "pong",
    file: "game-pong",
    name: "Paddle Duel",
    blurb: "First to seven. Beat the computer's paddle.",
    controls: "Mouse or W/S · first to 7"
  },
  {
    id: "mines",
    file: "game-mines",
    name: "Minefield",
    blurb: "Find the ten mines without opening one.",
    controls: "Click to open · right-click to flag"
  }
];
