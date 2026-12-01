import fs from "node:fs/promises";
import path from "node:path";

// The arcade's game launchers are published here so no game document or asset
// URL points at the Cloudflare relay. Each launcher fetches its bulk data from
// the pinned upstream mirror named in the page itself.
const OUT = "surge-games";
const ORIGIN = "https://seuss-arcade-hub.surge.sh";
// This mirror is its own origin, so "/" is the mirror's hub, not the arcade.
// #library is the one hash where the arcade opens its shelf; any other arcade
// URL sends the reader on to Seuss Search, so every way back names it.
const ARCADE = "https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/#library";
const JSD = "https://cdn.jsdelivr.net/gh";
const HW_ROOT = `${JSD}/nawsif/host@80b52b89d6e2739e79378ef2512cd86e2ef79c7c/HappyWheels/`;
const EAGLER = `${JSD}/shayderrr/eaglercraft@ba062f533d86966ff2bcddec4f5859aab7c23346`;
const slugs = ["1v1-lol","balatro","btd6","buckshot","centipede-arcade","fnae","garten-of-banban","lobcorp","mario-kart-64","peak","plague-inc","plants-vs-zombies-ds","pvz-portable","repo-halloween","run-2","slimeranch","snow-rider-3d","tabs","tomb-of-the-mask","zelda-oot"];

// Live services still need their own backends for accounts, matchmaking,
// moderation and streams. Each gets a Surge page: a full-height frame where the
// service allows embedding, and a launcher where X-Frame-Options or a CSP
// forbids it. The frame or launcher is the only part this site hosts.
const liveGames = [
  { slug:"toby", title:"Toby Web", icon:"❤️", src:"https://toby.booksforschool.online/", embed:true,
    note:"The live Undertale and Deltarune hub, framed by this Surge page." },
  { slug:"2v2", title:"2v2.io", icon:"🔫", src:"https://2v2.io/", embed:false, redirect:true,
    note:"The live building-simulator battle royale. This Surge page hands the whole tab to 2v2 so its Unity build gets a normal top-level origin; matchmaking uses 2v2's own servers." },
  { slug:"find-the-needle", title:"Find The Needle", icon:"🪡", src:"https://nawsif.github.io/FindTheNeedle/", embed:false, redirect:true,
    note:"The Godot build. This Surge page hands the whole tab to the game so its service worker can enable cross-origin isolation; its 1.7 GB pack streams from GitHub Pages. First open is long." },
  { slug:"kahoot", title:"Kahoot!", icon:"🟪", src:"https://kahoot.it/", embed:true,
    note:"The live Kahoot player, framed by this Surge page. Join with a PIN; games run on Kahoot's own servers." },
  { slug:"sillyos", title:"SillyOS", icon:"🖥️", src:"https://os.sillyprootsoda.com/", embed:true,
    note:"The live SillyOS desktop, framed by this Surge page. Its apps and proxy run on SillyOS's own host." },
  { slug:"projection", title:"Projection Studios", icon:"📽️", src:"https://projection-studios.dogeeats531.workers.dev/", embed:true,
    note:"The live Projection Studios catalogue, framed by this Surge page. Its catalogue calls and watch-party chat use its own backend." },
  { slug:"shuttle", title:"ShuttleTV", icon:"🎬", src:"https://shuttletv.pk/", embed:true,
    note:"The live ShuttleTV catalogue, framed by this Surge page. Streams and players load from ShuttleTV's own hosts." },
  { slug:"blooket", title:"Blooket", icon:"🟦", src:"https://www.blooket.com/", embed:false,
    note:"Blooket sends X-Frame-Options and a Cloudflare challenge, so it cannot run in a frame. Open it in its own tab; sign-in and live games stay on Blooket's servers." },
  { slug:"nowgg", title:"now.gg", icon:"🟡", src:"https://now.gg/", embed:false,
    note:"now.gg sends X-Frame-Options: SAMEORIGIN, so it cannot run in a frame. Open it in its own tab; its cloud games stay on now.gg's servers." },
  { slug:"movy", title:"Movy", icon:"🍿", src:"https://www.movy.sx/", embed:false,
    note:"Movy sends X-Frame-Options: DENY, so it cannot run in a frame. Open it in its own tab; its catalogue and streams stay on Movy's hosts." },
  { slug:"youshows", title:"YouShows", icon:"🎞️", src:"https://youshows.org/", embed:false,
    note:"YouShows sends X-Frame-Options: SAMEORIGIN, so it cannot run in a frame. Open it in its own tab; its catalogue and players stay on YouShows' hosts." },
  { slug:"old-minecraft", title:"Minecraft Legacy", icon:"⛏️", src:"https://mclegacy.pages.dev/", embed:false,
    note:"Minecraft Legacy sends a frame-ancestors policy that forbids embedding. Open it in its own tab; the game and its saves stay on its own site." }
];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}
function livePage(game) {
  const title = escapeHtml(game.title);
  const src = escapeHtml(game.src);
  const note = escapeHtml(game.note);
  const icon = escapeHtml(game.icon);
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Seuss Arcade</title>
<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b0c0f;color:#f3f0e8;font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}a{color:#ffd166}header{position:fixed;inset:0 0 auto;height:42px;display:flex;align-items:center;gap:14px;padding:0 14px;background:#0b0c0fe8;border-bottom:1px solid #ffffff18;backdrop-filter:blur(10px);z-index:3;font-size:13px}header a{text-decoration:none;white-space:nowrap}header strong{flex:1;text-align:center;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}iframe{position:fixed;inset:42px 0 0;width:100%;height:calc(100% - 42px);border:0;background:#000}main{min-height:100vh;display:grid;place-items:center;padding:28px}.card{width:min(620px,100%);padding:34px;border:1px solid #ffffff1f;border-radius:22px;background:radial-gradient(120% 120% at 0 0,#1b2230 0,#101116 55%,#0b0c0f 100%);box-shadow:0 24px 80px #0009}.icon{font-size:54px;line-height:1;margin-bottom:14px}h1{margin:0 0 10px;font-size:clamp(28px,5vw,40px);letter-spacing:-.03em}p{margin:0 0 22px;color:#b9b4a8}.button{display:inline-block;padding:13px 20px;border-radius:999px;background:#ffd166;color:#15120a;font-weight:700;text-decoration:none}.button:focus-visible,header a:focus-visible{outline:3px solid #8ce2ff;outline-offset:3px}.back{display:inline-block;margin-top:18px;color:#b9b4a8;text-decoration:none;font-size:13px}</style></head><body>`;
  if (game.redirect) {
    return `${head}<main><section class="card"><div class="icon" aria-hidden="true">${icon}</div><h1>${title}</h1><p>${note}</p>
<a class="button" href="${src}">Continue to ${title} ↗</a><br><a class="back" href="${ARCADE}">← Back to the arcade</a></section></main>
<script>setTimeout(function(){location.replace(${JSON.stringify(game.src)})},900);</script></body></html>`;
  }
  if (game.embed) {
    return `${head}<header><a href="${ARCADE}">← Arcade</a><strong>${title}</strong><a href="${src}" target="_blank" rel="noopener noreferrer">Open in a new tab ↗</a></header>
<iframe src="${src}" title="${title}" allow="fullscreen; autoplay; clipboard-write; encrypted-media; gamepad" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
<noscript><p style="padding:60px 20px">This page needs JavaScript and frames to show ${title}. <a href="${src}">Open it directly</a>.</p></noscript></body></html>`;
  }
  return `${head}<main><section class="card"><div class="icon" aria-hidden="true">${icon}</div><h1>${title}</h1><p>${note}</p>
<a class="button" href="${src}">Open ${title} ↗</a><br><a class="back" href="${ARCADE}">← Back to the arcade</a></section></main></body></html>`;
}

async function get(url, type = "text") {
  const response = await fetch(url, { headers: { "user-agent": "SeussArcadeSurgeBuilder/1.0" }, redirect: "follow" });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  if (type === "buffer") return Buffer.from(await response.arrayBuffer());
  return response.text();
}
async function write(rel, data) {
  const file = path.join(OUT, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
  console.log("wrote", rel, typeof data === "string" ? data.length : data.size);
}
async function clone(slug) {
  await write(`${slug}/index.html`, await fs.readFile(path.join("games", slug, "index.html"), "utf8"));
}

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });
for (const slug of slugs) await clone(slug);

// 1v1.LOL: pinned manifest published beside the launcher.
await write("1v1-lol/2.7.json", await fs.readFile(path.join("games", "1v1-lol", "2.7.json")));

// Dispatch: the page keeps its own GitHub-hosted scripts and data, with the
// large Git LFS payloads read straight from media.githubusercontent.com.
let dispatch = await get("https://nawsif.github.io/hctapsid/index.html");
if (!dispatch.includes("game.js")) throw new Error("Dispatch entry changed");
dispatch = dispatch.replace(/<head\b[^>]*>/i, match => match + '<base href="https://nawsif.github.io/hctapsid/">');
dispatch = dispatch.replace(/<\/body>/i, `<script>(function(){
if(typeof WebAssembly.Suspending==="function"&&typeof WebAssembly.promising==="function")return;
var status=document.getElementById("status");
if(status)status.textContent="Dispatch needs WebAssembly JSPI, which this browser does not offer.";
})();</script></body>`);
await write("dispatch/index.html", dispatch);

// Happy Wheels: the port already names the pinned jsDelivr asset root. Its
// config call is CORS-locked to totaljerkface.com, so answer it locally.
let happy = await get("https://nawsif.github.io/html/happywheels");
if (!happy.includes("HappyWheels")) throw new Error("Happy Wheels entry changed");
if (!happy.includes('src="https://tinklehost.github.io/intro.js"')) throw new Error("Happy Wheels intro script changed");
happy = happy.replace(/<head\b[^>]*>/i, match => match + `<script>(function(){
var from="https://totaljerkface.com/hw-steam/config.json",to=location.origin+"/happywheels/config.json",native=window.fetch;
if(typeof native!="function")return;
window.fetch=function(input,init){try{var url=typeof input==="string"?input:(input&&input.url)||"";
if(url.indexOf(from)===0)input=to+(url.indexOf("?")>=0?url.slice(url.indexOf("?")):"");
}catch(e){}return native.call(this,input,init);};})();</script>`);
await write("happywheels/index.html", happy);
await write("happywheels/config.json", await get("https://totaljerkface.com/hw-steam/config.json"));

// Minecraft 1.8 Wurst: the owner-supplied Drive file, verified by size.
const wrust = await get("https://drive.usercontent.google.com/download?id=1TBtrBMMw9w9lqc3Z3aw4CARG_O04abIM&export=download&confirm=t", "buffer");
if (wrust.length !== 27847113) throw new Error(`Minecraft Wurst size changed: ${wrust.length}`);
const wrustText = wrust.toString("utf8");
if (!/<html/i.test(wrustText)) throw new Error("Minecraft Wurst is not an HTML document");
await write("minecraft-18-wrust/index.html", wrustText);

// Minecraft 1.8 Mods: the four pinned EaglerForge chunks are stitched here.
const forge = [1,2,3,4].map(n => `${EAGLER}/PineTools.com_files/cleaglerforge.html.part${n}`);
for (const url of forge) {
  const head = await fetch(url, { method: "HEAD" });
  if (!head.ok) throw new Error(`${url} -> HTTP ${head.status}`);
}
await write("minecraft-18-mods/index.html", `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EaglerForge</title>
<style>html,body{margin:0;height:100%;background:#0b1410;color:#eafff1;font:15px system-ui}#status{position:fixed;inset:0;display:grid;place-items:center;padding:24px;text-align:center}</style>
</head><body><div id="status" role="status">Loading EaglerForge…</div><script>
"use strict";
const parts=${JSON.stringify(forge)};
(async()=>{
 let html="";
 for(const url of parts){
   const response=await fetch(url);
   if(!response.ok)throw new Error(url.split("/").pop()+" returned HTTP "+response.status);
   html+=await response.text();
 }
 if(!/<html/i.test(html))throw new Error("The Forge chunks did not form a page");
 document.open();document.write(html);document.close();
})().catch(error=>{document.getElementById("status").textContent="EaglerForge could not load: "+error.message;});
</script></body></html>`);

// UwU Client: one self-contained document assembled from its two pinned parts.
const uwu = (await get(`${EAGLER}/uwuclient/cluwuclient.html.part1`)) + (await get(`${EAGLER}/uwuclient/cluwuclient.html.part2`));
if (!/<html/i.test(uwu) || uwu.length < 30000000) throw new Error("UwU Client parts are incomplete");
await write("uwu-client/index.html", uwu);

// Live-service pages. Nothing from these services is copied: the Surge page
// either frames the service or hands off to it in a new tab.
for (const game of liveGames) await write(`${game.slug}/index.html`, livePage(game));

// The catalogue hub, so the Surge host is browsable without the arcade.
const links = ["1v1-lol","balatro","btd6","buckshot","centipede-arcade","dispatch","fnae","garten-of-banban","happywheels","lobcorp","mario-kart-64","minecraft-18-mods","minecraft-18-wrust","peak","plague-inc","plants-vs-zombies-ds","pvz-portable","repo-halloween","run-2","slimeranch","snow-rider-3d","tabs","tomb-of-the-mask","uwu-client","zelda-oot"];
const liveSlugs = liveGames.map(game => game.slug);
await write("index.html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Seuss Arcade games</title>
<style>:root{color-scheme:dark}body{margin:0;padding:28px;background:#0b0b0b;color:#f2f2f2;font:16px system-ui,sans-serif}h1{margin:0 0 6px}h2{margin:28px 0 6px;font-size:18px}p{color:#a9a9a9;line-height:1.5}ul{columns:220px;padding-left:20px}li{margin:7px 0}a{color:#cfe6ff}</style></head><body>
<h1>Seuss Arcade games</h1><p>Self-contained game launchers. Bulk data comes from each game's pinned mirror.</p>
<ul>${links.map(slug => `<li><a href="/${slug}/index.html">${slug}</a></li>`).join("")}</ul>
<h2>Live services</h2><p>Framed from Surge, or opened in their own tab where the service forbids embedding.</p>
<ul>${liveGames.map(game => `<li><a href="/${game.slug}/index.html">${escapeHtml(game.title)}</a></li>`).join("")}</ul>
<p><a href="${ARCADE}">Back to the arcade</a></p></body></html>`);

// The mirror is its own origin, so "/" is the mirror hub and the arcade root
// itself bounces to Seuss Search. Every generated page that offers a way back
// must name the shelf hash, and none may keep a root-relative back link.
for (const page of [...liveSlugs.map(slug => `${slug}/index.html`), "index.html"]) {
  const text = await fs.readFile(path.join(OUT, page), "utf8");
  if (!text.includes(`href="${ARCADE}"`)) throw new Error(`${page} has no link back to ${ARCADE}`);
  if (text.includes('href="/"')) throw new Error(`${page} still has a root-relative back link`);
}

// Fail the build if any published page still names the retired relay.
for (const slug of [...links, ...liveSlugs]) {
  const file = path.join(OUT, slug, "index.html");
  const text = await fs.readFile(file, "utf8");
  if (text.includes("seuss-arcade-relay")) throw new Error(`${file} still names the relay`);
}
console.log(`Surge game mirror ready: ${links.length + liveGames.length} pages at ${ORIGIN}`);
