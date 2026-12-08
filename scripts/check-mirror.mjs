import fs from "node:fs/promises";
import path from "node:path";
import { MIRROR_ORIGIN, HUB_ORIGIN, SURGE_MIRRORS, mirrorPageUrl, sitePagePath } from "./surge-mirrors.mjs";

// Deployment check for the game mirror pages. `check-arcade-routing.mjs` is
// offline and proves the catalogue matches the map and that every same-site
// copy exists; this script also reads those committed copies and fetches the
// Surge fallback pages a browser will fetch, so a missing or stale publish
// fails before a player finds it.
// Run it after `npx surge surge-mirror seuss-arcade-mirror.surge.sh`.
const errors = [];
let mirrorPages = 0;
let hubPages = 0;
const ROOT_RELATIVE = /(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/i;
const RETIRED = /workers\.dev\/mirror\/|seuss-arcade-relay\.damonrosshutchins\.workers\.dev\/mirror\//;

for (const entry of SURGE_MIRRORS) {
  if (entry.host === "mirror") {
    const file = sitePagePath(entry);
    try {
      const local = await fs.readFile(file, "utf8");
      if (!local.includes(`<base href="${entry.source}">`))
        errors.push(entry.id + ": site page does not point its base at " + entry.source);
      if (ROOT_RELATIVE.test(local))
        errors.push(entry.id + ": site page still has a root-relative URL");
      if (local.includes(MIRROR_ORIGIN))
        errors.push(entry.id + ": site page still names the Surge mirror");
      if (entry.coi) {
        if (!local.includes("coi-serviceworker.js"))
          errors.push(entry.id + ": site page does not load its isolation worker");
        try {
          if (!(await fs.stat(path.join("games", entry.slug, "coi-serviceworker.js"))).isFile())
            throw 0;
        } catch {
          errors.push(entry.id + ": isolation worker is missing from games/" + entry.slug);
        }
      }
    } catch {
      errors.push(entry.id + ": missing site copy at " + file);
    }
  }

  const url = mirrorPageUrl(entry);
  let response;
  try {
    response = await fetch(url, { headers: { "cache-control": "no-cache" } });
  } catch (error) {
    errors.push(entry.id + ": " + url + " could not be reached (" + error.message + ")");
    continue;
  }
  const text = await response.text();
  if (response.status !== 200) {
    errors.push(entry.id + ": " + url + " returned HTTP " + response.status);
    continue;
  }
  if (RETIRED.test(text)) errors.push(entry.id + ": page still names the retired Worker mirror");
  if (entry.host === "hub") { hubPages++; continue; }
  mirrorPages++;
  if (!text.includes(`<base href="${entry.source}">`))
    errors.push(entry.id + ": page does not point its base at " + entry.source);
  if (ROOT_RELATIVE.test(text))
    errors.push(entry.id + ": page still has a root-relative URL");
  if (entry.coi) {
    if (!text.includes("coi-serviceworker.js"))
      errors.push(entry.id + ": fallback page does not load its isolation worker");
    const worker = MIRROR_ORIGIN + "/" + entry.slug + "/coi-serviceworker.js";
    const workerResponse = await fetch(worker, { headers: { "cache-control": "no-cache" } });
    if (workerResponse.status !== 200)
      errors.push(entry.id + ": fallback isolation worker returned HTTP " + workerResponse.status);
  }
}

const home = await fetch(MIRROR_ORIGIN + "/index.html", { headers: { "cache-control": "no-cache" } });
if (home.status !== 200) errors.push("Mirror hub returned HTTP " + home.status);

if (errors.length) {
  for (const error of errors) console.error("GAME MIRROR CHECK FAILED:", error);
  process.exitCode = 1;
} else {
  console.log(`Game mirrors verified: ${mirrorPages} same-site pages under games/<slug>/ and ` +
    `${mirrorPages} Surge fallback pages at ${MIRROR_ORIGIN}, plus ${hubPages} status-checked hub pages at ${HUB_ORIGIN}.`);
  console.log("This checks the committed documents, bases, isolation workers and the published fallback, not engine gameplay.");
}
