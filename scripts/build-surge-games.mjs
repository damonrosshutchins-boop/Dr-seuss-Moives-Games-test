import fs from "node:fs/promises";
import path from "node:path";

// The arcade's game launchers are published here so no game document or asset
// URL points at the Cloudflare relay. Each launcher fetches its bulk data from
// the pinned upstream mirror named in the page itself.
const OUT = "surge-games";
const ORIGIN = "https://seuss-arcade-hub.surge.sh";
const JSD = "https://cdn.jsdelivr.net/gh";
const HW_ROOT = `${JSD}/nawsif/host@80b52b89d6e2739e79378ef2512cd86e2ef79c7c/HappyWheels/`;
const EAGLER = `${JSD}/shayderrr/eaglercraft@ba062f533d86966ff2bcddec4f5859aab7c23346`;
const slugs = ["1v1-lol","balatro","btd6","buckshot","centipede-arcade","fnae","garten-of-banban","lobcorp","mario-kart-64","peak","plague-inc","plants-vs-zombies-ds","pvz-portable","repo-halloween","run-2","slimeranch","snow-rider-3d","tabs","tomb-of-the-mask","zelda-oot"];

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

// The catalogue hub, so the Surge host is browsable without the arcade.
const links = ["1v1-lol","balatro","btd6","buckshot","centipede-arcade","dispatch","fnae","garten-of-banban","happywheels","lobcorp","mario-kart-64","minecraft-18-mods","minecraft-18-wrust","peak","plague-inc","plants-vs-zombies-ds","pvz-portable","repo-halloween","run-2","slimeranch","snow-rider-3d","tabs","tomb-of-the-mask","uwu-client","zelda-oot"];
await write("index.html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Seuss Arcade games</title>
<style>:root{color-scheme:dark}body{margin:0;padding:28px;background:#0b0b0b;color:#f2f2f2;font:16px system-ui,sans-serif}h1{margin:0 0 6px}p{color:#a9a9a9;line-height:1.5}ul{columns:220px;padding-left:20px}li{margin:7px 0}a{color:#cfe6ff}</style></head><body>
<h1>Seuss Arcade games</h1><p>Self-contained game launchers. Bulk data comes from each game's pinned mirror.</p>
<ul>${links.map(slug => `<li><a href="/${slug}/index.html">${slug}</a></li>`).join("")}</ul>
<p><a href="https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/">Back to the arcade</a></p></body></html>`);

// Fail the build if any published page still names the retired relay.
for (const slug of [...links, "dispatch", "happywheels"]) {
  const file = path.join(OUT, slug, "index.html");
  const text = await fs.readFile(file, "utf8");
  if (text.includes("seuss-arcade-relay")) throw new Error(`${file} still names the relay`);
}
console.log(`Surge game mirror ready: ${links.length} games at ${ORIGIN}`);
