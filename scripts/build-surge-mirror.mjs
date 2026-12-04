import fs from "node:fs/promises";
import path from "node:path";
import { MIRROR_ORIGIN, HUB_ORIGIN, SURGE_MIRRORS, mirrorPageUrl } from "./surge-mirrors.mjs";

// Publishes the game entry pages that used to be served by the Worker's
// /mirror/* routes at https://seuss-arcade-mirror.surge.sh. Surge is static and
// caps a project at 450 MB, so each page
// is the game's own entry document with one addition: an absolute <base> that
// sends its relative URLs back to the pinned directory that carries the build
// and data. The pages run themselves; there is no proxy in the request path.
//
// Publish with:
//   node scripts/build-surge-mirror.mjs
//   npx surge surge-mirror seuss-arcade-mirror.surge.sh
const OUT = "surge-mirror";
const ARCADE = "https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/#library";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}
function withSlash(url) {
  return url.endsWith("/") ? url : url + "/";
}
async function get(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "SeussArcadeSurgeMirror/1.0" },
    redirect: "follow"
  });
  if (!response.ok) throw new Error(url + " -> HTTP " + response.status);
  const text = await response.text();
  if (!text) throw new Error(url + " returned an empty document");
  return text;
}
async function write(rel, data) {
  const file = path.join(OUT, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
  console.log("wrote", rel, typeof data === "string" ? data.length : data.byteLength);
}

// The only rewrite a page needs. Surge hosts the document; the pinned
// directory hosts everything the document names relatively. Root-relative
// attributes would leave the game directory, so they get the same origin.
export function mirrorDocument(html, entry) {
  const source = withSlash(entry.source);
  const base = `<base href="${escapeHtml(source)}">`;
  let out = html;
  if (/<base\b[^>]*>/i.test(out)) out = out.replace(/<base\b[^>]*>/i, base);
  else out = out.replace(/<head\b[^>]*>/i, match => match + base);
  out = out.replace(/(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/gi, "$1" + source);
  out = out.replace(/url\(\s*(["']?)\/(?!\/)/gi, "url($1" + source);
  if (entry.dropServiceWorker) {
    // A service worker script must be same-origin with its page; on Surge the
    // game's own ./service-worker.js is on the source host, so the call would
    // only raise a rejected promise. The worker is an optional offline cache.
    out = out.replace(
      /navigator\.serviceWorker\.register\(\s*['"]\.\/service-worker\.js['"]\s*,\s*\{[^}]*\}\s*\)\s*;?/,
      "/* cross-origin service worker omitted by the mirror */"
    );
  }
  return out;
}

function redirectDocument(entry) {
  const target = escapeHtml(entry.source);
  const title = escapeHtml(entry.id);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Opening ${title} · Seuss Arcade</title>
<meta http-equiv="refresh" content="0;url=${target}">
<style>:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0c0f;color:#f3f0e8;font:15px/1.55 system-ui,sans-serif}a{color:#ffd166}.card{max-width:560px;padding:28px;border:1px solid #ffffff1f;border-radius:18px;background:#12141a}</style>
</head><body><main class="card"><p>Opening this game on its publisher, where its emulator gets the cross-origin isolation it needs…</p>
<p><a href="${target}">Continue now ↗</a></p><p><a href="${ARCADE}">← Back to the arcade</a></p></main>
<script>location.replace(${JSON.stringify(entry.source)});</script></body></html>`;
}

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });

const publishing = SURGE_MIRRORS.filter(entry => entry.host === "mirror");
for (const entry of publishing) {
  if (entry.kind === "redirect") {
    await write(path.join(entry.slug, "index.html"), redirectDocument(entry));
    continue;
  }
  const source = withSlash(entry.source);
  const html = await get(source + "index.html");
  let mirrored = mirrorDocument(html, entry);
  for (const [from, to] of entry.patch || []) {
    if (!mirrored.includes(from)) throw new Error(entry.slug + " is missing the patch target: " + from);
    mirrored = mirrored.split(from).join(to);
  }
  const base = `<base href="${escapeHtml(source)}">`;
  if (!mirrored.includes(base)) throw new Error(entry.slug + " has no mirror base");
  await write(path.join(entry.slug, "index.html"), mirrored);
}

// A browsable hub, so the mirror is usable without the arcade.
const cards = SURGE_MIRRORS.map(entry => {
  const url = mirrorPageUrl(entry);
  const where = entry.host === "hub" ? "Surge arcade hub" : "Surge mirror";
  return `<li><a href="${escapeHtml(url)}">${escapeHtml(entry.id)}</a> <small>${where}</small></li>`;
}).join("");
await write("index.html", `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Seuss Arcade mirror</title>
<meta name="robots" content="noindex">
<style>:root{color-scheme:dark}body{margin:0;padding:32px;background:#0b0b0b;color:#f2f2f2;font:16px system-ui,sans-serif}h1{margin:0 0 6px}p{color:#a9a9a9;line-height:1.5}ul{columns:260px;padding-left:20px}li{margin:9px 0}a{color:#cfe6ff}small{color:#8a8a8a}</style>
</head><body><h1>Seuss Arcade mirror</h1>
<p>Game entry pages on ${escapeHtml(MIRROR_ORIGIN)}. Each page loads its build from its own pinned host; the EmulatorJS, Unity and live-service pages stay on ${escapeHtml(HUB_ORIGIN)}.</p>
<ul>${cards}</ul>
<p><a href="${ARCADE}">Back to the arcade</a></p></body></html>`);
await write("robots.txt", "User-agent: *\nDisallow: /\n");

// Fail the build rather than publish a page that would leave the mirror.
for (const entry of publishing) {
  const file = path.join(OUT, entry.slug, "index.html");
  const text = await fs.readFile(file, "utf8");
  if (text.includes("seuss-arcade-relay") || text.includes("workers.dev"))
    throw new Error(entry.slug + " still names the retired Worker mirror");
  if (entry.kind === "page") {
    if (/<base\b(?![^>]*href="https:\/\/[^"]+\/")/i.test(text))
      throw new Error(entry.slug + " has a relative base");
    if (/(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/i.test(text))
      throw new Error(entry.slug + " still has a root-relative URL");
  }
}
console.log(`Surge mirror ready: ${publishing.length} pages at ${MIRROR_ORIGIN}; ` +
  `${SURGE_MIRRORS.length - publishing.length} game pages stay on ${HUB_ORIGIN}`);
