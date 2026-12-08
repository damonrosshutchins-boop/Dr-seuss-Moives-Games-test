import fs from "node:fs/promises";
import path from "node:path";
import { SITE_MIRRORS, sitePagePath } from "./surge-mirrors.mjs";
import {
  withSlash, mirrorDocument, redirectDocument, fetchDocument, assertMirroredDocument
} from "./mirror-documents.mjs";

// The catalogue used to frame https://seuss-arcade-mirror.surge.sh/<slug>/.
// Every one of those documents is now published with the arcade at
// games/<slug>/index.html, so the player loads it from its own origin and the
// game's build still streams from the pinned directory named by its <base>.
//
// Regenerate the committed copies after changing scripts/surge-mirrors.mjs:
//   node scripts/build-site-mirrors.mjs
const ARCADE = "https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/#library";

for (const entry of SITE_MIRRORS) {
  const relative = sitePagePath(entry);
  let document;
  if (entry.kind === "redirect") {
    document = redirectDocument(entry, ARCADE);
  } else {
    const source = withSlash(entry.source);
    const html = await fetchDocument(source + "index.html", "SeussArcadeSiteMirror/1.0");
    document = mirrorDocument(html, entry);
    for (const [from, to] of entry.patch || []) {
      if (!document.includes(from)) throw new Error(entry.slug + " is missing the patch target: " + from);
      document = document.split(from).join(to);
    }
  }
  assertMirroredDocument(document, entry);
  if (document.includes("seuss-arcade-mirror.surge.sh"))
    throw new Error(entry.slug + " still names the Surge mirror host");
  const file = path.join(...relative.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, document);
  console.log("wrote", relative, document.length);
}
console.log(`Site mirror pages ready: ${SITE_MIRRORS.length} pages under games/<slug>/`);
