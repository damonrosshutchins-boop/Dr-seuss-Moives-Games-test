import fs from "node:fs/promises";
import path from "node:path";
import { MIRROR_ORIGIN, HUB_ORIGIN, SURGE_MIRRORS, mirrorPageUrl } from "./surge-mirrors.mjs";
import {
  escapeHtml, withSlash, mirrorDocument, fetchDocument, assertMirroredDocument
} from "./mirror-documents.mjs";

// Publishes the game entry pages that used to be served by the Worker's
// /mirror/* routes at https://seuss-arcade-mirror.surge.sh as a browsable
// fallback. The catalogue itself now plays the copies published with this site
// under games/<slug>/ (scripts/build-site-mirrors.mjs). Surge is static and
// caps a project at 450 MB, so each page is the game's own entry document with
// one addition: an absolute <base> that sends its relative URLs back to the
// pinned directory that carries the build and data. Paper Mario's page also
// ships its isolation worker.
//
// Publish with:
//   node scripts/build-surge-mirror.mjs
//   npx surge surge-mirror seuss-arcade-mirror.surge.sh
const OUT = "surge-mirror";
const ARCADE = "https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/#library";

async function write(rel, data) {
  const file = path.join(OUT, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
  console.log("wrote", rel, typeof data === "string" ? data.length : data.byteLength);
}

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });

const publishing = SURGE_MIRRORS.filter(entry => entry.host === "mirror");
for (const entry of publishing) {
  const source = withSlash(entry.source);
  const html = await fetchDocument(source + "index.html", "SeussArcadeSurgeMirror/1.0");
  let mirrored = mirrorDocument(html, entry);
  for (const [from, to] of entry.patch || []) {
    if (!mirrored.includes(from)) throw new Error(entry.slug + " is missing the patch target: " + from);
    mirrored = mirrored.split(from).join(to);
  }
  assertMirroredDocument(mirrored, entry);
  await write(path.join(entry.slug, "index.html"), mirrored);
  if (entry.coi) {
    const worker = path.join("games", entry.slug, "coi-serviceworker.js");
    await write(path.join(entry.slug, "coi-serviceworker.js"), await fs.readFile(worker));
  }
}

// A browsable hub, so the fallback is usable without the arcade.
const cards = SURGE_MIRRORS.map(entry => {
  const url = mirrorPageUrl(entry);
  const where = entry.host === "hub" ? "Surge arcade hub" : "Surge fallback";
  return `<li><a href="${escapeHtml(url)}">${escapeHtml(entry.id)}</a> <small>${where}</small></li>`;
}).join("");
await write("index.html", `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Seuss Arcade mirror</title>
<meta name="robots" content="noindex">
<style>:root{color-scheme:dark}body{margin:0;padding:32px;background:#0b0b0b;color:#f2f2f2;font:16px system-ui,sans-serif}h1{margin:0 0 6px}p{color:#a9a9a9;line-height:1.5}ul{columns:260px;padding-left:20px}li{margin:9px 0}a{color:#cfe6ff}small{color:#8a8a8a}</style>
</head><body><h1>Seuss Arcade mirror</h1>
<p>Fallback game entry pages on ${escapeHtml(MIRROR_ORIGIN)}. The catalogue plays the copies published with the arcade under games/&lt;slug&gt;/; each page loads its build from its own pinned host, and the EmulatorJS, Unity and live-service pages stay on ${escapeHtml(HUB_ORIGIN)}.</p>
<ul>${cards}</ul>
<p><a href="${ARCADE}">Back to the arcade</a></p></body></html>`);
await write("robots.txt", "User-agent: *\nDisallow: /\n");

for (const entry of publishing) {
  const file = path.join(OUT, entry.slug, "index.html");
  assertMirroredDocument(await fs.readFile(file, "utf8"), entry);
}
console.log(`Surge fallback ready: ${publishing.length} pages at ${MIRROR_ORIGIN}; ` +
  `${SURGE_MIRRORS.length - publishing.length} game pages stay on ${HUB_ORIGIN}`);
