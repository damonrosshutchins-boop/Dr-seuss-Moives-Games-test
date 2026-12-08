import fs from "node:fs/promises";
import path from "node:path";
import { MOVIE_MIRRORS, MOVIE_MIRROR_ORIGIN, RELAY_ORIGIN, movieMirrorUrl, movieRouteUrl } from "./movie-mirrors.mjs";

// Each movie card is a page on the Surge movie site, published at
// https://seuss-movies.surge.sh/. The page frames the service's arcade Worker
// mirror, which is where the page, its scripts, its catalogue calls and its
// streams are fetched and rewritten. The Surge page itself is only the fixed
// document the player embeds.
const OUT = "surge-movies";
const ARCADE = "https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/#library";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function head(title, extraStyle = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>:root{color-scheme:dark}*{box-sizing:border-box}html,body{margin:0;height:100%;background:#080b10;color:#f3f0e8;font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}a{color:#ffd166}header{position:fixed;inset:0 0 auto;height:42px;display:flex;align-items:center;gap:14px;padding:0 14px;background:#080b10e8;border-bottom:1px solid #ffffff18;backdrop-filter:blur(10px);z-index:3;font-size:13px}header a{text-decoration:none;white-space:nowrap}header strong{flex:1;text-align:center;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}iframe{position:fixed;inset:42px 0 0;width:100%;height:calc(100% - 42px);border:0;background:#000}
/* Embedded in the arcade player, the page is the frame: its standalone chrome
   (Arcade and original-site links) is dead inside the player's sandbox, so it
   is removed and the mirror takes the full height. */
html.framed header{display:none}html.framed iframe{inset:0;height:100%}
/* Loading veil: removed as soon as the Worker mirror's document loads. */#veil{position:fixed;inset:0;z-index:2;display:grid;place-items:center;gap:16px;padding:24px;text-align:center;background:radial-gradient(120% 120% at 50% 0,#17202b 0,#080b10 70%);transition:opacity .35s ease}#veil.gone{opacity:0;pointer-events:none}.spinner{width:38px;height:38px;border:3px solid #ffffff22;border-top-color:#ffd166;border-radius:50%;animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}#veil p{margin:0;color:#b9b4a8;max-width:34ch}#veil .hint{font-size:13px}#veil a{white-space:nowrap}@media (prefers-reduced-motion:reduce){.spinner{animation:none}}
${extraStyle}</style></head><body>`;
}

function mirrorPage(movie) {
  const name = escapeHtml(movie.name);
  const route = escapeHtml(movieRouteUrl(movie));
  const origin = escapeHtml(movie.origin);
  return head(movie.name + " · Seuss Cinema mirror") +
    `<header><a href="${ARCADE}">← Arcade</a><strong>${name}</strong><a href="${origin}" target="_blank" rel="noopener noreferrer">Original site ↗</a></header>
<div id="veil"><div class="spinner" aria-hidden="true"></div><p>Opening ${name}…</p><p class="hint">If it does not load, <a href="${route}">open the mirror directly</a>.</p></div>
<iframe src="${route}" title="${name}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-write" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
<noscript><p style="padding:70px 20px">This mirror needs JavaScript and frames to show ${name}. <a href="${route}">Open the mirror directly</a> or visit <a href="${origin}">${name}</a>.</p></noscript>
<script>(function(){var framed=false;try{framed=window.self!==window.top;}catch(error){framed=true;}if(framed)document.documentElement.className+=" framed";var veil=document.getElementById("veil"),frame=document.querySelector("iframe");if(framed){var hint=veil.querySelector(".hint");if(hint)hint.textContent="Opening the mirror…";}function clear(){veil.classList.add("gone");setTimeout(function(){if(veil.parentNode)veil.parentNode.removeChild(veil);},400);}frame.addEventListener("load",clear);setTimeout(function(){if(veil.parentNode)veil.querySelector(".hint").textContent=framed?"Still opening — this can take a little longer.":"Still opening — you can open the mirror directly if this page stays empty.";},15000);})();</script>
</body></html>`;
}

function landingPage() {
  const tiles = MOVIE_MIRRORS.map(movie => `<a class="tile" href="${escapeHtml(movieMirrorUrl(movie.slug))}" style="--tile:${escapeHtml(movie.bg)}">
  <span class="icon" aria-hidden="true">${escapeHtml(movie.icon)}</span>
  <span class="text"><strong>${escapeHtml(movie.name)}</strong><small>${escapeHtml(movie.blurb)}</small></span>
  <span class="go" aria-hidden="true">→</span>
</a>`).join("\n");
  return head("Seuss Cinema · movie mirrors") +
    `<header><a href="${ARCADE}">← Arcade</a><strong>Seuss Cinema · movie mirrors</strong><span aria-hidden="true">🍿</span></header>
<main><div class="intro"><p class="eyebrow">Surge mirrors</p><h1>Four cinemas, one arcade shelf.</h1><p class="lede">Every card below opens a Surge mirror page. The page frames the service's arcade Worker mirror, which fetches and rewrites the service's own page, scripts and catalogue calls, so accounts, players and streams stay on the service's hosts.</p></div>
<nav class="grid" aria-label="Movie mirrors">${tiles}</nav>
<p class="foot">The player embeds these pages directly: the relay cannot open TCP tunnels to the Cloudflare-held origins these services (and their mirror routes) live on. <a href="${ARCADE}">Back to the arcade</a></p></main>
<style>main{min-height:100vh;padding:74px clamp(18px,5vw,64px) 48px;max-width:1120px;margin:0 auto}.eyebrow{margin:0 0 10px;color:#ffd166;font-size:12px;letter-spacing:.18em;text-transform:uppercase}h1{margin:0 0 12px;font-size:clamp(30px,5.4vw,54px);line-height:1.02;letter-spacing:-.035em}.lede{max-width:62ch;margin:0;color:#b9b4a8}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px;margin-top:34px;padding:0}.tile{position:relative;display:flex;align-items:flex-start;gap:14px;min-height:150px;padding:22px;border:1px solid #ffffff1f;border-radius:18px;background:linear-gradient(140deg,#ffffff12,#ffffff05),var(--tile);color:#fff;text-decoration:none;overflow:hidden;transition:transform .18s ease,border-color .18s ease}.tile:hover,.tile:focus-visible{transform:translateY(-3px);border-color:#ffffff55}.tile:focus-visible{outline:3px solid #8ce2ff;outline-offset:3px}.tile .icon{font-size:34px;line-height:1}.tile .text{display:flex;flex-direction:column;gap:7px;min-width:0}.tile strong{font-size:19px;letter-spacing:-.01em}.tile small{color:#ffffffc9;font-size:13px}.tile .go{position:absolute;right:20px;bottom:16px;font-size:22px;opacity:.8}.foot{margin:34px 0 0;color:#8f9aa8;font-size:13px;max-width:80ch}</style>
</body></html>`;
}

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });
for (const movie of MOVIE_MIRRORS) {
  await fs.mkdir(path.join(OUT, movie.slug), { recursive: true });
  await fs.writeFile(path.join(OUT, movie.slug, "index.html"), mirrorPage(movie));
}
await fs.writeFile(path.join(OUT, "index.html"), landingPage());
await fs.writeFile(path.join(OUT, "CNAME"), "seuss-movies.surge.sh\n");
await fs.writeFile(path.join(OUT, "robots.txt"), "User-agent: *\nAllow: /\n");
console.log(`Built ${MOVIE_MIRRORS.length} Surge movie mirror pages plus the landing page in ${OUT}/`);
console.log(`Each page frames ${RELAY_ORIGIN}/movies/<service>/`);
console.log(`Publish with: npx surge ${OUT} ${MOVIE_MIRROR_ORIGIN.replace("https://", "")}`);
