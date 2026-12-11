// Writes appsscript/games.js from library.js, or with --check fails when the
// shipped table no longer matches the catalogue. The Pages build runs it, and
// the routing audit runs --check, so a new local game cannot go missing from
// the Google page without a visible failure.
import fs from "node:fs/promises";
import { GAMES_FILE, expectedGamesFile } from "./appsscript-games.mjs";

const next = await expectedGamesFile();
const count = (next.match(/^ {2}\[/gm) || []).length;

if (process.argv.includes("--check")) {
  const current = await fs.readFile(GAMES_FILE, "utf8").catch(() => "");
  if (current.replace(/\r\n/g, "\n") !== next) {
    console.error(
      GAMES_FILE + " is stale: library.js lists " + count + " local games. Run npm run build:appsscript-games."
    );
    process.exit(1);
  }
  console.log(GAMES_FILE + " matches library.js (" + count + " local games).");
} else {
  await fs.mkdir("appsscript", { recursive: true });
  await fs.writeFile(GAMES_FILE, next);
  console.log("Wrote " + GAMES_FILE + " with " + count + " local games.");
}
