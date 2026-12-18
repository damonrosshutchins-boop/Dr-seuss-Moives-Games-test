import fs from "node:fs/promises";
import path from "node:path";
import { libraryVersion } from "./stamp-library-version.mjs";
import { MIRROR_ORIGIN, HUB_ORIGIN, SURGE_MIRRORS, SITE_MIRRORS, mirrorPageUrl, sitePagePath, sitePageUrl } from "./surge-mirrors.mjs";
import { MOVIE_MIRROR_ORIGIN, RELAY_ORIGIN as MOVIE_RELAY_ORIGIN, ARCADE_ORIGIN, MOVIE_MEDIA_FEATURES, MOVIE_MIRRORS } from "./movie-mirrors.mjs";

// Build-time routing audit. Checks that catalogue links cannot accidentally
// bypass the restricted proxy, that local launchers were actually built, and
// that nothing still points at the retired Render service.
// This is not a browser gameplay test or a remote-server availability test.
const [html, libraryJs, client, arcadeWorker, searchPage, searchClient, fallback, politeness, cloak, aresPage, blobModule, gate, surgeMirrors, mirrorBuilder, movieMirrors, movieBuilder, siteMirrorBuilder, mirrorDocuments, readme, callsJs, callsRoom, callsCss, devServer, wranglerConfig, monoCss, monoEffects, pagesWorkflow] = await Promise.all([
  fs.readFile("index.html","utf8"),
  fs.readFile("library.js","utf8"),
  fs.readFile("proxy-client.js","utf8"),
  fs.readFile("cloudflare/arcade/worker.mjs","utf8"),
  fs.readFile("seuss-search.html","utf8"),
  fs.readFile("search-client.js","utf8"),
  fs.readFile("proxy-fallback.js","utf8"),
  fs.readFile("proxy-politeness.js","utf8"),
  fs.readFile("cloak.js","utf8"),fs.readFile("ares.html","utf8"),fs.readFile("blob-cloak.js","utf8"),
    fs.readFile("gate.js", "utf8"),
  fs.readFile("scripts/surge-mirrors.mjs", "utf8"),
  fs.readFile("scripts/build-surge-mirror.mjs", "utf8"),
  fs.readFile("scripts/movie-mirrors.mjs", "utf8"),
  fs.readFile("scripts/build-surge-movies.mjs", "utf8"),
  fs.readFile("scripts/build-site-mirrors.mjs", "utf8"),
  fs.readFile("scripts/mirror-documents.mjs", "utf8"),
  fs.readFile("README.md", "utf8"),
  fs.readFile("calls.js", "utf8"),
  fs.readFile("calls-room.js", "utf8"),
  fs.readFile("calls.css", "utf8"),
  fs.readFile("server.mjs", "utf8"),
  fs.readFile("cloudflare/arcade/wrangler.jsonc", "utf8"),
  fs.readFile("mono.css", "utf8"),
  fs.readFile("mono-effects.js", "utf8"),
  fs.readFile(".github/workflows/pages.yml", "utf8")
]);
const site=ARCADE_ORIGIN+"/Dr-seuss-Moives-Games-test/";
const base="/Dr-seuss-Moives-Games-test/";
// The catalogue moved to library.js so the search page can share it.
const rows=libraryJs.split(/\r?\n/).filter(row=>row.startsWith("{id:'"));
const errors=[];
if(!/<script\s+src="\.\/library\.js"/.test(html))errors.push("Arcade page does not load library.js");
try{new Function(libraryJs);}
catch(error){errors.push("library.js does not parse: "+error.message);}
// The whole catalogue lives in one inline script. A stray comma there leaves the
// live page with no cards while every row-parsing check above still passes.
for(const script of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)){
  if(/type\s*=\s*"module"/.test(script[1])||!script[2].trim())continue;
  try{new Function(script[2]);}
  catch(error){errors.push("Arcade inline script does not parse: "+error.message);}
}
if(rows.length<9)errors.push("Arcade catalogue entries could not be parsed");
const allowedMatch=client.match(/const allowed = new Set\(\[([^\]]+)\]\)/);
if(!allowedMatch)errors.push("Restricted proxy host allowlist not found");
const allowed=new Set((allowedMatch?.[1]||"").split(",").map(v=>v.trim().replace(/^"|"$/g,"")));
// Direct publisher frames never enter Scramjet, so they do not belong in the
// proxy allowlist. Keep their hosts explicit here instead.
const directHosts=new Set(["gtagwebstorage.boolonx.com"]);
const hostKnown=host=>[...allowed].some(candidate=>host===candidate||host.endsWith("."+candidate))||
  [...directHosts].some(candidate=>host===candidate||host.endsWith("."+candidate));
const approved=new Set(
  [...client.matchAll(/"https:\/\/[^"]+"/g)].map(match=>match[0].slice(1,-1))
);
// Every former mirror card names the same-site games/<slug>/ document, so it
// needs no Scramjet entry; Surge is only a browsable fallback. The
// EmulatorJS/Unity launchers are published here too, so their cards use the
// same-origin copy and the player never asks the hub for a document; Happy
// Wheels is the one hub page the proxy can carry.
const relayHost="seuss-arcade-relay.damonrosshutchins.workers.dev";
// The Worker's /mirror/* page routes are gone. Every former mirror card now
// names the same-site games/<slug>/ document, and scripts/surge-mirrors.mjs is
// the single map that the builders, the catalogue and this audit share.
const relayRoutes=new Set(["/","/movies/shuttle/","/movies/movy/","/movies/projection/","/movies/youshows/","/approved-games/2v2/","/approved-games/needle/","/approved-games/zelda-oot/"]);
const entries=rows.map(line=>({
  id:line.match(/^\{id:'([^']+)'/)?.[1],
  url:line.match(/url:'([^']+)'/)?.[1],
  openInTab:line.match(/openInTab:'([^']+)'/)?.[1],
  section:line.match(/section:'([^']+)'/)?.[1],
  local:line.includes("local:true"),
  direct:line.includes("direct:true"),
  http:line.includes("http:true"),
  newTab:line.includes("newTab:true"),
  isolated:line.includes("needsIsolation:true"),
  external:line.includes("external:true")
}));
// The Movies tab loads each publisher page through Scramjet on the Worker's
// HTTP transport. The Wisp TCP tunnel cannot reach these Cloudflare-held hosts,
// so that route is what makes the card work; the Surge copy remains a
// standalone mirror and must never come back as the card's destination.
for(const movie of MOVIE_MIRRORS){
  const entry=entries.find(candidate=>candidate.id===movie.id);
  if(!entry)errors.push("Movie card is missing: "+movie.id);
  else if(entry.url!==movie.origin)
    errors.push(movie.id+": movie card must load its own page through the Worker HTTP transport");
  else if(entry.direct)errors.push(movie.id+": movie card must not frame the Surge mirror");
  else if(!entry.http)errors.push(movie.id+": movie card must name the Worker HTTP transport");
  else if(entry.openInTab!==movie.origin)
    errors.push(movie.id+": movie fallback tab must stay on the service's own page");
}
if(libraryJs.includes(MOVIE_MIRROR_ORIGIN))
  errors.push("Catalogue still frames the Surge movie mirror");
const gorilla=entries.find(entry=>entry.id==="gorilla-tag-web");
if(!gorilla)errors.push("Gorilla Tag card is missing");
else{
  const expected="https://gtagwebstorage.boolonx.com/index.html";
  if(gorilla.url!==expected)errors.push("Gorilla Tag must use the current boolonx build");
  if(!gorilla.direct)errors.push("Gorilla Tag must be embedded directly, not relayed through Scramjet");
  if(gorilla.openInTab!==expected)errors.push("Gorilla Tag must keep the same-host fallback tab");
}
if(/seuss-gorilla-tag\.surge\.sh/.test(libraryJs+client))errors.push("Gorilla Tag still points at the retired split-part Surge build");
// Geometry Dash's launcher lives on the same GitHub Pages origin as the arcade,
// which Scramjet refuses to fetch through its own proxy prefix. It must stay a
// direct frame or the card fails with an Internal Service Worker Error.
const geometryDash=entries.find(entry=>entry.id==="geometry-dash-webport");
if(!geometryDash)errors.push("Geometry Dash card is missing");
else if(!geometryDash.direct)errors.push("Geometry Dash must be embedded directly, not proxied from the arcade origin");
// Haste's page is on the same GitHub Pages origin and its service worker
// stitches the split Unity build. A cross-origin player frame would not expose
// that service worker, so the card opens the page in its own tab instead of
// embedding a frame that would stall at 0% outside the published site.
const haste=entries.find(entry=>entry.id==="haste-webport");
if(!haste)errors.push("Haste card is missing");
else{
  const expected="https://damonrosshutchins-boop.github.io/haste-webport/";
  if(haste.url!==expected)errors.push("Haste must use its current GitHub Pages build");
  if(!haste.newTab)errors.push("Haste must open in its own tab for its service worker");
  if(haste.openInTab!==expected)errors.push("Haste must keep the same-build fallback tab");
}
if(entries.some(entry=>entry.id==="cinema"))errors.push("Retired Seuss Cinema card is still in the catalogue");
for(const retired of ["cinema.html","cinema.css","cinema.js"]){
  try{await fs.access(path.join("dist",retired));errors.push("Retired Cinema file is still published: "+retired);}catch{}
}
const seenIds=new Set();
for(const entry of entries){
  if(!entry.id)continue;
  if(seenIds.has(entry.id))errors.push("Duplicate catalogue id: "+entry.id);
  seenIds.add(entry.id);
}
const knownHost=value=>{
  try{
    const probe=new URL(value);
    const host=probe.hostname.toLowerCase();
    return probe.protocol==="https:" && hostKnown(host);
  }catch{return false;}
};
for(const mirror of SURGE_MIRRORS){
  const entry=entries.find(candidate=>candidate.id===mirror.id);
  if(!entry){errors.push("Game mirror card is missing: "+mirror.id);continue;}
  const pageUrl=sitePageUrl(mirror);
  if(mirror.id==="zelda-oot"){
    // Zelda plays in the Worker's .dev frame: the launcher, the emulator and the
    // two game parts all come from the relay, so the card names that route and
    // the fallback tab stays there too.
    const proxied="https://"+relayHost+"/approved-games/zelda-oot/";
    if(entry.url!==proxied)errors.push("zelda-oot: card must load the Worker launcher");
    if(!entry.direct)errors.push("zelda-oot: card must frame the proxied launcher");
    if(entry.openInTab!==proxied)errors.push("zelda-oot: fallback tab must stay on the Worker launcher");
    continue;
  }
  if(mirror.host==="mirror"){
    // The catalogue plays the copy published with this site, never the
    // separate Surge host; the Surge project stays a browsable fallback.
    if(entry.url!==pageUrl)errors.push(mirror.id+": mirror card must use "+pageUrl);
    if(!entry.local)errors.push(mirror.id+": mirror card must load a page served with the arcade");
    if(entry.direct)errors.push(mirror.id+": mirror card must not be framed directly from another host");
    if(mirror.coi&&!entry.newTab)errors.push(mirror.id+": isolated page must open in a full tab");
    try{
      const page=await fs.readFile(sitePagePath(mirror),"utf8");
      if(!page.includes(`<base href="${mirror.source}">`))
        errors.push(mirror.id+": site page does not point its base at "+mirror.source);
      if(/(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/i.test(page))
        errors.push(mirror.id+": site page still has a root-relative URL");
      if(page.includes(MIRROR_ORIGIN))errors.push(mirror.id+": site page still names the Surge mirror");
      if(mirror.coi){
        if(!page.includes("coi-serviceworker.js"))
          errors.push(mirror.id+": isolated page does not load its worker");
        try{
          if(!(await fs.stat(path.join("games",mirror.slug,"coi-serviceworker.js"))).isFile())throw 0;
        }catch{errors.push(mirror.id+": isolation worker is missing");}
      }
    }catch{errors.push(mirror.id+": site page is missing at "+sitePagePath(mirror));}
  }else{
    // A hub page published with the arcade is served from this site, so no
    // frame requests the Surge hub. The hub copy stays a browsable fallback.
    const expected=mirrorPageUrl(mirror);
    const servedHere=entry.local&&entry.url===pageUrl;
    if(!servedHere&&entry.url!==expected)errors.push(mirror.id+": Surge hub card must use "+expected+" or "+pageUrl);
    if(!servedHere&&!entry.direct&&!approved.has(expected))
      errors.push(mirror.id+": Surge hub card is missing its approved proxy entry");
  }
}
for(const mirror of SITE_MIRRORS)
  if(!pagesWorkflow.includes(sitePagePath(mirror)))
    errors.push("Deploy check does not verify "+sitePagePath(mirror));
if(!pagesWorkflow.includes("games/paper-mario-ttyd/coi-serviceworker.js"))
  errors.push("Deploy check does not verify the Paper Mario isolation worker");
if(libraryJs.includes(MIRROR_ORIGIN))errors.push("Catalogue still frames the retired Surge mirror host");
// The retired Worker mirror must not creep back into the page or the catalogue.
if(/\/mirror\//.test(libraryJs))errors.push("Catalogue still points at a retired Worker /mirror/ route");
if(/PAGE_MIRRORS|pageMirrorFor|servePageMirror|safePageMirrorPath|pageMirrorHolds/.test(arcadeWorker))
  errors.push("Arcade worker still carries the retired game page mirror");
let localCount=0,remoteCount=0,isolatedCount=0,directCount=0,newTabCount=0,externalCount=0;
for(const entry of entries){
  if(!entry.id||!entry.url){errors.push("Unrecognized catalogue row: "+JSON.stringify(entry));continue;}
  let url;
  try{url=new URL(entry.url,site);}catch{errors.push("Invalid URL for "+entry.id);continue;}
  if(entry.isolated)isolatedCount++;
  if(entry.local){
    localCount++;
    if(url.origin!==new URL(site).origin||!url.pathname.startsWith(base))
      errors.push(entry.id+": local launcher points off-site");
    else{
      const relative=decodeURIComponent(url.pathname.slice(base.length));
      const dest=path.resolve("dist",relative);
      const root=path.resolve("dist")+path.sep;
      if(!dest.startsWith(root))errors.push(entry.id+": launcher path escapes dist");
      else{
        try{if(!(await fs.stat(dest)).isFile())errors.push(entry.id+": launcher is not a file");}
        catch{errors.push(entry.id+": built launcher missing at "+relative);}
      }
    }
  }else if(entry.external){
    // A service that refuses framing and owns its sign-in is catalogued as a
    // link out, so it must never carry a proxied destination.
    externalCount++;
    if(url.protocol!=="https:")errors.push(entry.id+": external link must be https");
  }else{
    // Cloudflare-held hosts refuse the relay's TCP sockets, so those approved
    // pages load their pinned URL in the frame instead of through the proxy.
    if(entry.direct)directCount++; else if(entry.newTab)newTabCount++; else remoteCount++;
    const host=url.hostname.toLowerCase();
    if(url.protocol!=="https:" || !hostKnown(host))
      errors.push(entry.id+": remote destination is not on a known host");
    // A card the player frames itself or opens in its own tab never passes
    // through Scramjet, so an exact proxy entry would be dead weight; what
    // matters is that its host is one the arcade knows.
    if(host===relayHost){
      if(!(entry.direct||entry.newTab)||!relayRoutes.has(url.pathname))
        errors.push(entry.id+": arcade mirror must be a known route framed directly or opened in a tab");
    }else if(!entry.direct&&!entry.newTab&&host!=="wasm.rip"&&host!=="shuttletv.pk"&&!approved.has(url.href))
      errors.push(entry.id+": missing exact approved proxy entry");
    if(entry.openInTab&&!knownHost(entry.openInTab))
      errors.push(entry.id+": fallback tab is not https on a known host");
  }
}
// Cookie Clicker is the one proxied card whose game-side behaviour lives in
// the worker: the official page is Cloudflare-challenged, so the card plays the
// current file mirror and sw.js injects the MIT Tatar menu into that document.
const cookieEntry=entries.find(entry=>entry.id==="cookie-clicker-mod-menu");
if(!cookieEntry)errors.push("Cookie Clicker Mod Menu card is missing");
else{
  if(cookieEntry.url!=="https://plasma4.github.io/cookieclicker/")
    errors.push("Cookie Clicker Mod Menu must use the current file mirror");
  if(cookieEntry.openInTab!=="https://orteil.dashnet.org/cookieclicker/")
    errors.push("Cookie Clicker Mod Menu must keep the official page fallback");
  if(cookieEntry.direct||cookieEntry.local||cookieEntry.newTab)
    errors.push("Cookie Clicker Mod Menu must stay in the proxy player");
}
try{
  const serviceWorker=await fs.readFile("sw.js","utf8");
  const builtWorker=await fs.readFile("dist/sw.js","utf8");
  const modLoader=await fs.readFile("dist/assets/cookie-clicker-mod-menu.js","utf8");
  for(const [name,worker] of [["sw.js",serviceWorker],["dist/sw.js",builtWorker]])
    if(!worker.includes("games/paper-mario-ttyd/")||
       !worker.includes("Cross-Origin-Opener-Policy")||
       !worker.includes("Cross-Origin-Embedder-Policy"))
      errors.push(name+" does not isolate the Paper Mario page");
  if(!serviceWorker.includes("injectCookieClickerMod")||!serviceWorker.includes("plasma4.github.io"))
    errors.push("sw.js does not inject the Cookie Clicker mod loader");
  if(cookieEntry&&!serviceWorker.includes('COOKIE_MIRROR_HOST = "'+new URL(cookieEntry.url).hostname+'"'))
    errors.push("sw.js Cookie mirror host does not match the card");
  if(!serviceWorker.includes("assets/cookie-clicker-mod-menu.js"))
    errors.push("sw.js does not name the Cookie Clicker mod loader asset");
  if(builtWorker.includes("__COOKIE_MOD_VERSION__"))
    errors.push("Built sw.js still has the Cookie Clicker loader placeholder");
  if(!/cookie-clicker-mod-menu\.js\?v=[a-f0-9]{8,}/.test(builtWorker))
    errors.push("Built sw.js does not hash-version the Cookie Clicker mod loader");
  if(!modLoader.includes("MIT License")||!modLoader.includes("window.injectMenu"))
    errors.push("Cookie Clicker mod loader is missing its license or boot hook");
  const builtIndex=await fs.readFile("dist/index.html","utf8");
  if(builtIndex.includes("__PROXY_CLIENT_VERSION__"))
    errors.push("Built index.html still has the player client placeholder");
  if(!/proxy-client\.js\?v=[a-f0-9]{8,}/.test(builtIndex))
    errors.push("Built index.html does not hash-version the player client");
}catch(error){
  errors.push("Cookie Clicker mod loader is not built: "+error.message);
}
const crazy = entries.find(entry => entry.id === "crazy-games");
const crazyCards = entries.filter(entry => entry.section === "crazy");
if (!crazy) errors.push("Crazy Games card is missing");
else {
  // The pinned URL is a GitHub Pages host on purpose: the relay cannot tunnel
  // to Cloudflare-fronted sites, and that is what left the old wrapper empty.
  if (crazy.url !== "https://games-site.github.io/")
    errors.push("Crazy Games card must use the games-site catalogue URL");
  if (crazy.direct || crazy.newTab || crazy.external)
    errors.push("Crazy Games card must open through the proxy");
  if (crazy.section !== "crazy")
    errors.push("Crazy Games card must belong to the Crazy Games section");
  if (crazy.openInTab !== "https://games-site.github.io/")
    errors.push("Crazy Games card must keep the catalogue fallback link");
}
if (crazyCards.length !== 1)
  errors.push("Crazy Games section must contain exactly one card");
if (/now\.gg|nowgg/i.test([libraryJs, html, arcadeWorker, client, searchPage, readme].join("\n")))
  errors.push("now.gg section or mirror is still present");
// The Haha Games wrapper is retired: it only framed a host the relay cannot
// reach, so no page or player may point readers back at it. The README is left
// out on purpose, because it records why the wrapper was dropped.
if (/hahagames/i.test([libraryJs, html, arcadeWorker, client, searchPage].join("\n")))
  errors.push("Retired Haha Games wrapper is still referenced");
if (/data-filter="web"|kind:'web'/.test([html, libraryJs, searchPage].join("\n")))
  errors.push("Web section or cards are still present");
for(const [label,source,required] of [
  ["Viewer restricted remote launcher",html,["await openProxied(frame,x.url","frame.src=path.href","location.assign(localUrl.href)","if(path.origin!==location.origin)"]],
  // The front door: every entry page starts locked and loads the same gate. The
  // password itself never appears in the source, only its SHA-256 digest.
  ["Password gate on the arcade",html,["class=\"seuss-gate-locked\"","data-surface=\"library\"","src=\"./gate.js\"","<noscript>","SeussGate?.whenUnlocked","whenUnlocked(()=>{"]],
  ["Password gate on the search page",searchPage,["class=\"seuss-gate-locked\"","src=\"./gate.js\"","<noscript>","SeussGate?.whenUnlocked","whenUnlocked(() => open(initial))","whenUnlocked(() => setTimeout"]],
  ["Password gate on the Ares page",aresPage,["class=\"seuss-gate-locked\"","src=\"./gate.js\"","<noscript>"]],
  ["Password gate client",gate,["seuss-gate-locked","seussGate","crypto.subtle.digest","PASSWORD_HASH","localStorage.setItem","window.SeussGate","seuss:unlocked","whenUnlocked","shieldKeys","form.requestSubmit()"]],
  ["Tab disguise on the arcade",html,["src=\"./cloak.js\"","id=\"cloakOpts\"","id=\"cloakButton\"","id=\"cloakPop\"","data-cloak=\"off\"","syncCloakButtons","href=\"./ares.html\"","id=\"cloakBlobFrame\"","sandbox=\"allow-scripts allow-popups allow-popups-to-escape-sandbox\""]],
  ["Tab disguise on the search page",searchPage,["src=\"./cloak.js\"","src=\"./blob-cloak.js\"","id=\"blobPillFrame\""]],
  ["Scramjet restricted Wisp client",client,["controller.createFrame(iframe)","frame.go(target.href)","wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/","Only approved games and movie destinations","browserLikeTransport","proxy-headers.js","politeTransport","proxy-politeness.js"]],
  ["Cloudflare relay policy",arcadeWorker,["isPrivateHost","connect({ hostname: host, port })","function denyOrigin","ALLOW_PRIVATE_IPS","const SELF_ORIGIN"]],
  // The movie cards depend on this route: it is the only path from the player
  // to a Cloudflare-held movie host, and its cookies and framing are what make
  // the proxied page work.
  ["Worker HTTP transport",arcadeWorker,["HTTP_TRANSPORT_PATH = \"/http\"","pathname === HTTP_TRANSPORT_PATH","handleHttpTransport","handleHttpTransportSocket","x-seuss-target","x-seuss-set-cookie","x-seuss-redirect","transportReferer","HTTP_TRANSPORT_TIMEOUT_MS"]],
  ["Worker HTTP transport client",client,["const HTTP_RELAY","class WorkerHttpTransport","x-seuss-target","x-seuss-headers","x-seuss-set-cookie","x-seuss-redirect","HTTP_RELAY.replace(/^http/, \"ws\")","politeTransport(WorkerHttpTransport)"]],
  // The search client navigates through a frame handle it owns, and a lost route
  // must be probed and repaired before the reader sees a static-host 404.
  ["Seuss Search v3 client",searchClient,["wss://wisp.freewisp.org/","DualTransport",".go(target.href)","html.duckduckgo.com/html/?q=","mojeek.com/search","Only http and https pages","browserLikeTransport","politeTransport","proxy-fallback.js?v=5","probeRouting","setupMessagePort","recoverFrame","normalizedRelay","SCRAMJET_PARAMS","frameDestination","destinationFromRoute","frameReadiness","isTransientFailure","watch?v=","readEngine","transportStatus"]],
  ["Seuss Search v3 dual transport",fallback,["class DualTransport","classifyTransportError","isAbort","SAFE_METHODS","preferenceFor","combinedError","ProxyTransportError","WebSocket handshake","ssl connect error"]],
  ["Rate-limit politeness",politeness,["429","503","retry-after","politeTransport"]],
  ["Blank disguise full screen",cloak,["requestFullscreen","exitFullscreen","fullscreenchange","userActivation","focusIsInOwnFrame","FRAME_FOCUS_MS"]],
  // The blob:null tab only works if its launcher stays inside a sandboxed frame
  // without allow-same-origin, which is where a Blob URL comes out opaque.
  ["Blob:null cloak tab",cloak,["blobLauncher","SeussBlob.mount"]],
  ["Blob:null launcher module",blobModule,["shellDocument","launcherDocument","mount","URL.createObjectURL","blob:null","referrerpolicy=\"no-referrer\""]],
  ["Seuss Search v3 page",searchPage,["<title>Seuss Search v3</title>","data-surface=\"search\"","<span class=\"pill\">V3</span>","id=\"monoParticles\"","id=\"searchForm\"","id=\"relayOpts\"","id=\"engineOpts\"","id=\"transportPill\"","id=\"diagRows\"","id=\"toLibrary\"","id=\"bootError\"","id=\"fullscreenToggle\"","__seussMarkReady","mono.css","mono-effects.js","search-client.js?v=31"]],
  ["Monochrome library launch portal",html,["id=\"letterPortalToggle\"","role=\"switch\"","mono.css","mono-effects.js","SeussMono.portal"]],
  ["Letter portal effect",monoEffects,["function playPortal","letter-portal","prefers-reduced-motion","SeussMono","portal"]],
  ["Search particle field",monoEffects,["function startParticles","drawConnections","pointermove","prefers-reduced-motion","monoParticles"]],
  ["Seuss Search relay choice",searchClient,["readRelay","writeRelay","relayUrlError","seuss-relay","DEFAULT_RELAY","BLOCKED_RELAY_HOSTS"]],
  ["Cloudflare relay worker",arcadeWorker,["cloudflare:sockets","class WispRelay","wisp-1","ALLOW_PRIVATE_IPS"]],
  ["Pinned game routes",arcadeWorker,["emu-4.2.3","https://cdn.emulatorjs.org/4.2.3/data/","zelda-oot/rom.n64.part1","ZELDA_ROUTE","ZELDA_LAUNCHER","serveZeldaLauncher","centipede/rom.zip","run2/Run2.swf","run2/ruffle.js","run2/4d882486fa9bfce731b9.wasm","run2/f7f28eb60b84863611ca.wasm","uwuclient/cluwuclient.html.part1","uwuclient/cluwuclient.html.part2","/approved-games/uwu-client/index.html","tomb-mask/UnityLoader.js","tomb-mask/totm.json","tomb-mask/totm.data.unityweb","tomb-mask/totm.wasm.code.unityweb","tomb-mask/totm.wasm.framework.unityweb","snow-rider/Build/UnityLoader.js","snow-rider/Build/SnowRider3D-gd-1.json","snow-rider/Build/SnowRider3D-gd-1.data.unityweb","snow-rider/Build/SnowRider3D-gd-1.wasm.code.unityweb","snow-rider/Build/SnowRider3D-gd-1.wasm.framework.unityweb.js","btd6Commit","gartenCommit","gartenFiles","/approved-assets/garten/","a82c94ea3e9a2f2cbc2e1d925007947134b4f156","repoHalloweenCommit","approvedRepoHalloweenFile","/approved-assets/repo-halloween/","edd5e11fae76bfe8966633f19a6e43935874a8b4","approvedBtd6Asset","/approved-assets/btd6/","9546494b3052e8e078fb28df7430ac35f42a8787"]],
  ["1v1.LOL pinned Unity route",arcadeWorker,["oneVOneCommit","af28b6e4c6ac08827a3404d33defd626cd236f74","n-101-1/1@","/approved-assets/imported/1v1/","new URL(file, base)"]],
  ["1v1.LOL Firebase relay",arcadeWorker,["FIREBASE_ROUTE","firebaseUpstreams","identitytoolkit","securetoken.googleapis.com","firestore.googleapis.com","serve11FirebaseSdk","handleFirebaseRelay","firebaseSdkAssets"]],
  ["Gamble With Your Friends pinned Cloudflare route",arcadeWorker,["gambleCommit","d7b3ac61ce6d2cb98e212dfa01ba0df413539a53","Camzzz-vrgt/gamble-with-your-friends-web","approvedGambleFile","gambleRoute"]],
  ["Buckshot pinned Cloudflare route",arcadeWorker,["buckshotCommit","f8a263b4da11c181e02e31086e5a5c8bc2dd1457","Random-Red-Dude-809-4456/buckshot","approvedBuckshotFile","buckshotRoute"]],
  ["Pinned Unity mirrors",arcadeWorker,["unityMirrors","approvedUnityMirrorFile","d4ce675e5ab1bddd8ef03994129d31a8c8b34c67","eb5348fe5a0f17956daaea873fb161c7142ed0a7","a8815a5edf746b24ebd8028273c4de80c8f67821","79306ef07b5456ebdc6d25dc023aa61184c1ae27","631e27caca8f082cd60c8d374f7a7a96d422e26f"]],
  ["Firebase endpoint lock",arcadeWorker,["firebaseIdtMethods","approvedFirebaseTarget","FIREBASE_FIRESTORE_PREFIX"]],
  ["Happy Wheels mirror",arcadeWorker,["HW_ROUTE","HW_ASSET_ROOT","80b52b89d6e2739e79378ef2512cd86e2ef79c7c","happyWheelsHtml","serveHappyWheelsApi","serveHappyWheelsBackendConfig","HW_CONFIG_ORIGIN"]],
  ["Tab disguise artwork",html,["id=\"cloakIcon\"","assets/cloak/classroom.png","assets/cloak/docs.png","assets/cloak/slides.png","assets/cloak/drive.png","assets/cloak/sheets.png","assets/cloak/search.png","assets/cloak/gmail.png","assets/cloak/kahoot.png","assets/cloak/canva.png","assets/cloak/canvas.png","assets/cloak/iready.png","SeussCloak.icons"]],
  ["Tab disguise artwork on the search page",searchPage,["assets/cloak/classroom.png","assets/cloak/docs.png","assets/cloak/slides.png","assets/cloak/drive.png","assets/cloak/sheets.png","assets/cloak/search.png","assets/cloak/gmail.png","assets/cloak/kahoot.png","assets/cloak/canva.png","assets/cloak/canvas.png","assets/cloak/iready.png"]],
  ["Dispatch mirror",arcadeWorker,["DISPATCH_ROUTE","DISPATCH_LFS_ROOT","dispatchHtml","media.githubusercontent.com"]],
  ["Projection Studios movie mirror",arcadeWorker,["MOVIE_ROUTE","MOVIE_ORIGIN","serveMovieApp","serveMovieSocket","movieRewrite","MOVIE_FRAME_ANCESTORS","projection-studios.dogeeats531.workers.dev"]],
  // Browsers check frame-ancestors against the whole ancestor chain, so a mirror
  // policy that names only the Surge page still leaves the nested route blank.
  ["Movie mirror framing policy",arcadeWorker,["MOVIE_FRAME_ANCESTORS","frame-ancestors 'self'",MOVIE_MIRROR_ORIGIN,"http://127.0.0.1:*","http://localhost:*"]],
  // A movie mirror's players need media permissions the player grants; the
  // Surge page can only delegate what the player already gave it. The player's
  // own frame tag is asserted against the shared feature list after this table.
  ["Toby Web mirror",arcadeWorker,["TOBY_ROUTE","TOBY_ORIGIN","TOBY_API_ORIGIN","serveToby","tobyRewrite","themes-api.booksforschool.online"]],
  ["2v2.io mirror with ads blocked",arcadeWorker,["TWOV2_ROUTE","TWOV2_ORIGIN","serveTwoVTwo","twoVTwoRewrite","TWOV2_AD_BLOCK","content-security-policy"]],
  ["Mirror client-route routing",arcadeWorker,["siteFromReferer(request)","sec-fetch-mode","url.searchParams.has(\"_rsc\")","request.method === \"GET\"","const arcadeOwned = pathname.startsWith(\"/approved-\")"]],
  ["Movy data API mirror",arcadeWorker,["https://db.wecollege.net","/movies/movy/vendor-db"]],
  ["Surge game mirror map",surgeMirrors,[MIRROR_ORIGIN,HUB_ORIGIN,"SURGE_MIRRORS","SITE_MIRRORS","mirrorPageUrl","sitePagePath","sitePageUrl","dropServiceWorker","coi",...SURGE_MIRRORS.map(mirror=>mirror.slug)]],
  ["Surge fallback builder",mirrorBuilder,[MIRROR_ORIGIN,"surge-mirror","Surge fallback ready","coi-serviceworker.js"]],
  ["Game mirror documents",mirrorDocuments,["mirrorDocument","<base href=","coi-serviceworker.js","COI_BOOT"]],
  ["Same-site mirror builder",siteMirrorBuilder,["sitePagePath","mirrorDocument","games/","coi-serviceworker.js","Site mirror pages ready"]],
  ["Movie mirror map",movieMirrors,[MOVIE_MIRROR_ORIGIN,MOVIE_RELAY_ORIGIN,"MOVIE_MIRRORS",...MOVIE_MIRRORS.map(movie=>movie.slug)]],
  ["Movie Surge mirror builder",movieBuilder,[MOVIE_MIRROR_ORIGIN,"surge-movies","<iframe","movieRouteUrl","MOVIE_MIRRORS"]],
  ['Mirrored game gate and isolation',arcadeWorker,['serveGateAsset','pathname === "/gate.js"','GATE_TTL_MS','AbortSignal.timeout(5000)','if (html && site.isolation) {','out.set("cross-origin-opener-policy", "same-origin")','out.set("cross-origin-embedder-policy", "require-corp")','if (pathname === site.root) return Response.redirect','crossorigin="anonymous"']],
]){
  for(const snippet of required)if(!source.includes(snippet))errors.push(label+": missing "+snippet);
}
// A framing policy is only in force where a mirror applies it, so check each
// generic movie policy and Projection's document response rather than one exact
// policy string: a harmless reorder keeps passing, a dropped directive fails.
const ancestorsExpression=/const MOVIE_FRAME_ANCESTORS = ([^;]+);/.exec(arcadeWorker)?.[1]||"";
if(!ancestorsExpression.includes("PAGES_ORIGIN")&&!ancestorsExpression.includes(ARCADE_ORIGIN))
  errors.push("Movie framing policy does not name the arcade origin");
if(!ancestorsExpression.includes(MOVIE_MIRROR_ORIGIN))
  errors.push("Movie framing policy does not name the Surge origin");
const siteMirrorSource=arcadeWorker.slice(arcadeWorker.indexOf("const SITE_MIRRORS"),arcadeWorker.indexOf("const SITE_MIRROR_LIST"));
for(const slug of ["movy","shuttle","youshows"]){
  const start=siteMirrorSource.indexOf('root: "/movies/'+slug+'"');
  const policyStart=siteMirrorSource.indexOf("policy: [",start);
  const policyEnd=siteMirrorSource.indexOf("].join(",policyStart);
  if(start<0||policyStart<0||policyEnd<0||!siteMirrorSource.slice(policyStart,policyEnd).includes("MOVIE_FRAME_ANCESTORS"))
    errors.push("Movie mirror framing policy is missing from "+slug);
}
if(!arcadeWorker.includes('out.set("content-security-policy", MOVIE_FRAME_ANCESTORS)'))
  errors.push("Projection movie mirror does not send the framing policy");
if(!arcadeWorker.includes('const PAGES_ORIGIN = "'+ARCADE_ORIGIN+'"'))
  errors.push("Worker PAGES_ORIGIN and movie-mirrors ARCADE_ORIGIN disagree");
// The player's own frame must carry every feature the Surge pages delegate.
// Check the tag's allow attribute, not the page: the comment above the viewer
// names the features too and would satisfy a whole-document search.
const playerFrame=/<iframe id="frame"[^>]*>/.exec(html)?.[0]||"";
if(!playerFrame) errors.push("Player frame not found");
else{
  const playerAllow=new Set((/<iframe\b[^>]*\ballow="([^"]*)"/.exec(playerFrame)?.[1]||"").split(";").map(token=>token.trim()).filter(Boolean));
  for(const feature of MOVIE_MEDIA_FEATURES)
    if(!playerAllow.has(feature)) errors.push("Movie permissions in the player: missing "+feature+" on the player frame");
  if(!playerFrame.includes('sandbox="allow-scripts allow-forms allow-same-origin allow-pointer-lock"'))
    errors.push("Player frame sandbox changed");
}
// Every game now loads through the Cloudflare Worker; the Render service is gone.
// The Search page, client and router are checked by the endpoint-specific rule
// below instead: they name Render only to explain why a relay is refused.
for(const [label,source] of [["arcade page",html],["player client",client]]){
  if(/onrender\.com/.test(source))errors.push(label+": still points at the retired Render service");
}
// Seuss Search v3 is no longer allowed to use a Workers or Render relay. The
// words may appear in the rejection message, but a wss endpoint on either host
// would mean the bug is back.
for(const [label,source] of [["search page",searchPage],["search client",searchClient],["transport router",fallback]]){
  if(/wss?:\/\/[^"'\s]*(?:workers\.dev|onrender\.com)/i.test(source))
    errors.push(label+": uses a blocked workers.dev/onrender.com relay endpoint");
}
if(!/## Seuss Search v3/.test(readme))errors.push("README has no Seuss Search v3 section");
if(!/wisp\.freewisp\.org/.test(readme))errors.push("README does not name the built-in Search relay");
if(!/Search v3 no longer uses this relay/.test(await fs.readFile("cloudflare/wisp-relay/README.md","utf8")))
  errors.push("The standalone Wisp relay README still tells Search to use a workers.dev endpoint");
if(!/Seuss Search <b>v3<\/b>/.test(html))errors.push("Arcade sidebar still links to an older Seuss Search brand");
if(!/Seuss Search v3 library grid/.test(libraryJs))errors.push("Library comment still names Seuss Search v2");
for(const name of await fs.readdir("games")){
  const file=path.join("games",name,"index.html");
  let source;
  try{source=await fs.readFile(file,"utf8");}catch{continue;}
  if(/onrender\.com/.test(source))errors.push(file+": still points at the retired Render service");
  if(/<\s*iframe\b[^>]*seuss-arcade-hub\.surge\.sh/i.test(source))
    errors.push(file+": frames the Surge arcade hub directly");
}
// No game may reach the retired relay. Launchers either keep their files on
// the same site or name one of the pinned mirrors: jsDelivr, EmulatorJS, GitHub
// raw, a game's own host, or the Surge mirror that hosts the de-relayed pages.
for(const name of await fs.readdir("games")){
  const file=path.join("games",name,"index.html");
  let source;
  try{source=await fs.readFile(file,"utf8");}catch{continue;}
  // BeamNG's packs are the one approved use of this Worker from a game page:
  // a fixed, path-restricted proxy that must stay absolute on GitHub Pages.
  const withoutBeamngPacks=source.replaceAll("https://seuss-arcade-relay.damonrosshutchins.workers.dev/approved-games/beamng/packs/","");
  if(/seuss-arcade-relay\.damonrosshutchins\.workers\.dev/.test(withoutBeamngPacks))
    errors.push(file+": still points at the retired game relay");
}
try{
  const surgeIndex=await fs.readFile(path.join("surge-games","index.html"),"utf8");
  if(!/<title>Seuss Arcade games<\/title>/.test(surgeIndex))errors.push("Surge game mirror has no hub page");
  for(const name of await fs.readdir(path.join("surge-games"))){
    const file=path.join("surge-games",name,"index.html");
    let source;
    try{source=await fs.readFile(file,"utf8");}catch{continue;}
    if(/seuss-arcade-relay\.damonrosshutchins\.workers\.dev/.test(source))
      errors.push(file+": still points at the retired game relay");
  }
}catch{}

// Rocket League now opens this repository's own page in a full tab, where its
// coi-serviceworker can supply cross-origin isolation, instead of a Worker
// mirror route.
try {
  const rocket=entries.find(entry=>entry.id==="rocket-legue");
  if(!rocket)errors.push("Rocket League card is missing");
  else if(!rocket.newTab||!rocket.isolated)
    errors.push("Rocket League must open in its own cross-origin-isolated tab");
  await fs.access(path.join("dist","games","rocket-legue","index.html"));
  await fs.access(path.join("dist","games","rocket-legue","coi-serviceworker.js"));
}catch{errors.push("Rocket League page or its isolation worker is missing from the build");}
// God of Sparta is published from this site now, so the page and its gzipped
// build must be in the deployed folder and nothing may point at the relay.
for(const file of ["index.html","gow-boot.js","index.js","index.wasm.gz","index.data.gz","coi-serviceworker.js"]){
  try{await fs.access(path.join("dist","games","gow-sparta",file));}
  catch{errors.push("God of Sparta build is missing: games/gow-sparta/"+file);}
}
try{
  const spartaPage=await fs.readFile(path.join("games","gow-sparta","index.html"),"utf8");
  if(/seuss-arcade-relay\.damonrosshutchins\.workers\.dev/.test(spartaPage))errors.push("God of Sparta page still points at the relay");
  if(!/src="?gow-boot.js/.test(spartaPage))errors.push("God of Sparta page does not load gow-boot.js");
}catch{}
// The relay kept a PSP rewrite and file route after the game moved here. It is
// gone now, so a reappearing handler means the retired copy is back.
if(arcadeWorker.includes("/approved-games/gow-sparta"))errors.push("arcade worker still carries the retired God of Sparta route");
if(arcadeWorker.includes("psp-web-damon.surge.sh"))errors.push("arcade worker still reads the retired PSP Surge source");
// Ares is the null-origin cloak launcher: it must ship in the build and keep the
// sandbox that makes its blob URL opaque, with no host of its own in the tab.
for(const snippet of ["blob:null","allow-scripts allow-popups allow-popups-to-escape-sandbox","about:blank#ares","SeussBlob.shellDocument","SeussBlob.launcherDocument"])
  if(!aresPage.includes(snippet))errors.push("Ares cloak page: missing "+snippet);
try{await fs.access(path.join("dist","ares.html"));}
catch{errors.push("Ares cloak page is missing from the build: ares.html");}
try{await fs.access(path.join("dist","blob-cloak.js"));}
catch{errors.push("Blob:null launcher module is missing from the build: blob-cloak.js");}
// Pages serves library.js with a ten-minute max-age, so both built pages must
// name its content hash; an unversioned or stale reference can show an old
// catalogue for minutes after a deploy.
try{
  const version=await libraryVersion("dist");
  for(const page of ["index.html","seuss-search.html"]){
    const built=await fs.readFile(path.join("dist",page),"utf8");
    const reference=built.match(/<script\s+src="\.\/library\.js(\?v=[0-9a-f]+)?"/);
    if(!reference)errors.push("Built "+page+" does not load library.js");
    else if(reference[1]!=="?v="+version)
      errors.push("Built "+page+" loads "+(reference[1]||"an unversioned library.js")+
        " instead of ?v="+version);
  }
}catch(error){errors.push("Built pages cannot be checked for the library version: "+error.message);}
// Every disguise shows Google's own product artwork, so each preset needs its
// file present in the published build.
for(const name of ["classroom","docs","slides","drive","sheets","search","gmail","kahoot","canva","canvas","iready"]){
  try{await fs.access(path.join("assets","cloak",name+".png"));}
  catch{errors.push("Missing disguise artwork: assets/cloak/"+name+".png");}
}
try{await fs.access(path.join("assets","tab-away.png"));}
catch{errors.push("Missing unfocused-tab cover: assets/tab-away.png");}
try{await fs.access(path.join("dist","gate.js"));}
catch{errors.push("Password gate is missing from the build: gate.js");}
// Every locally published launcher a card can open is gated too, so a known
// /games/... URL cannot step around the front door.
// Every published top-level game page is an entry point, whether or not a card
// names it, so check the output tree rather than a hand-kept list of card URLs.
const gatedPages=[];
try{
  for(const dir of await fs.readdir(path.join("dist","games"),{withFileTypes:true})){
    if(!dir.isDirectory())continue;
    for(const file of await fs.readdir(path.join("dist","games",dir.name),{withFileTypes:true})){
      if(file.isFile()&&/\.html?$/i.test(file.name))gatedPages.push(`games/${dir.name}/${file.name}`);
    }
  }
}catch{errors.push("Published game pages are missing from the build");}
for(const relative of gatedPages){
  let page;
  try{page=await fs.readFile(path.join("dist",relative),"utf8");}
  catch{continue;}
  if(!page.includes("seuss-gate-locked")||!page.includes("gate.js"))
    errors.push("Published game page is not password-gated: "+relative);
}
// Seuss Calls: the Seuss Lounge plus custom servers served by the Worker's
// CallsRoomServer, with the same protocol from the local dev server. The
// retired Supabase project and its private invite rooms must not come back.
if(!html.includes('id="callsOverlay"'))errors.push("Seuss Calls overlay is missing from index.html");
if(!html.includes('id="callsChannelList"'))errors.push("Seuss Calls has no dynamic channel list");
if(!callsJs.includes("LOBBY_CHANNELS"))errors.push("calls.js has no fallback channel set");
if(!callsRoom.includes("CUSTOM_CHANNELS")||!callsRoom.includes('id: "general"')||!callsRoom.includes('id: "announcements"')||!callsRoom.includes('id: "voice"'))errors.push("calls-room.js has no default server channels");
if(!html.includes('id="callsMini"'))errors.push("Seuss Calls minimised dock is missing");
if(!html.includes('id="callsNameGate"'))errors.push("Seuss Calls username gate is missing");
if(!html.includes('id="callsMessages"'))errors.push("Seuss Calls chat log is missing");
if(!html.includes('id="callsJoinVoice"'))errors.push("Seuss Calls join-voice control is missing");
if(!html.includes('id="callsCamera"')||!html.includes('id="callsMiniCamera"'))errors.push("Seuss Calls camera controls are missing");
if(!html.includes('id="callsProfile"'))errors.push("Seuss Calls account card has no profile button");
if(!html.includes('id="callsPopOut"')||!html.includes('>PiP</span>'))errors.push("Seuss Calls top PiP toggle is missing");
if(!callsJs.includes("facingMode")||!callsJs.includes("CrOS"))errors.push("Seuss Calls does not prefer the Chromebook selfie camera");
if(!callsJs.includes("addTransceiver(\"video\"")||!callsCss.includes("calls-tile-has-video"))errors.push("Seuss Calls camera video is not wired into the voice stage");
if(!callsJs.includes("addOfferMedia")||!callsJs.includes("addAnswerMedia")||!callsJs.includes("setRemoteDescription"))errors.push("Seuss Calls peer media negotiation is not split between offer and answer");
if(!/<script[^>]+src="\.\/calls(?:\.js|\.[a-f0-9]{12}\.js)(?:\?[^"]*)?"/.test(html))errors.push("Arcade page does not load calls.js");
if(!/<link[^>]+href="\.\/calls(?:\.css|\.[a-f0-9]{12}\.css)(?:\?[^"]*)?"/.test(html))errors.push("Arcade page does not load calls.css");
if(/supabase/i.test(html+callsJs+readme))errors.push("Seuss Calls still references the retired Supabase project");
if(!callsJs.includes("/calls/ws"))errors.push("calls.js does not name the room endpoint");
if(!callsJs.includes("RTCPeerConnection"))errors.push("calls.js does not build the voice peer connection");
if(!callsJs.includes("calls-minimized")||!callsCss.includes("calls-minimized"))errors.push("Seuss Calls minimise mode is not wired");
if(!html.includes('id="callsRetry"'))errors.push("Seuss Calls has no retry action when the room is unreachable");
if(!html.includes('id="callsGateCancel"'))errors.push("Seuss Calls username gate cannot be dismissed");
if(!html.includes('id="callsPasswordInput"')||!/id="callsPasswordInput"[^>]*required/.test(html)||!/id="callsPasswordInput"[^>]*minlength="6"/.test(html))errors.push("Seuss Calls gate does not require a six-character password");
if(!html.includes('id="callsCodeInput"')||!callsJs.includes("pendingAccessCode")||!callsRoom.includes("accessCodeTries"))errors.push("Seuss Calls gate has no optional owner access code");
if(!callsRoom.includes("setServerRank")||!callsJs.includes("callsSettingsRanks"))errors.push("server owners cannot manage member ranks");
if(!callsRoom.includes("rankMentions")||!callsJs.includes("calls-msg-mentioned"))errors.push("Seuss Calls rank mentions are not wired");
if(!callsRoom.includes("camera(member")||!callsRoom.includes("camera: Boolean"))errors.push("Seuss Calls camera presence is not relayed by the room");
if(!html.includes('id="callsCameraFlip"')||!html.includes('id="callsMiniCameraFlip"'))errors.push("Seuss Calls front/back camera switches are missing");
if(!html.includes('id="callsProfileDialog"')||!html.includes('id="callsTyping"')||!html.includes('id="callsColorList"'))errors.push("Seuss Calls profile, reaction or typing controls are missing");
if(!callsJs.includes("renderReactions")||!callsJs.includes("toggleReaction")||!callsJs.includes("renderTyping")||!callsJs.includes("PROFILE_COLORS"))errors.push("Seuss Calls reactions, typing and profile are not wired");
if(!callsRoom.includes("cleanReactions")||!callsRoom.includes("setProfile(member")||!callsRoom.includes("typing(member"))errors.push("Seuss Calls room does not relay reactions, typing and profiles");
if(!callsCss.includes(".calls-reactions")||!callsCss.includes(".calls-react-picker")||!callsCss.includes(".calls-color-list"))errors.push("Seuss Calls reactions or profile styles are missing");
if(!callsJs.includes("messageEdit")||!callsJs.includes("messageDelete")||!callsJs.includes("openMessageEditor")||!callsJs.includes("confirmDeleteMessage"))errors.push("Seuss Calls message editing and deletion are not wired");
if(!callsRoom.includes("editMessage(member")||!callsRoom.includes("deleteMessage(member")||!callsRoom.includes("editedAt"))errors.push("Seuss Calls room does not persist edits and deletions");
if(!callsCss.includes(".calls-edit-input")||!callsCss.includes(".calls-msg-deleted-text")||!callsCss.includes(".calls-msg-action"))errors.push("Seuss Calls edit/delete styles are missing");
if(!callsJs.includes("HEAD DEV")||!callsJs.includes("state.headDev")||!callsJs.includes("headdev"))errors.push("Seuss Calls Head Dev badge is not wired");
if(!/applyRoleBadge\(els\.meRole,\s*state\.headDev\s*\?\s*"headdev"\s*:\s*isOwner\(\)/.test(callsJs))errors.push("Seuss Calls Head Dev identity loses priority when the account owns the server");
if(!callsJs.includes("function applyRoleBadge"))errors.push("Seuss Calls identity does not use the shared role badge renderer");
if(!html.includes('id="callsMobileServers"')||!callsJs.includes("mobileServers")||!callsCss.includes(".calls-mobile-servers"))errors.push("Seuss Calls phone server picker is missing");
if(!callsJs.includes("readPopupSize")||!callsJs.includes("savePopupSize")||!callsCss.includes(".calls-in-popup .calls-resize"))errors.push("a popped-out Seuss Calls window cannot be resized or remembers its size");
if(!html.includes('id="callsDisplayNameInput"')||!html.includes('id="callsAvatarInput"')||!callsJs.includes("prepareAvatar"))errors.push("Seuss Calls display names and profile pictures are missing");
if(!callsRoom.includes("displayName:")||!callsRoom.includes("avatar:")||!callsRoom.includes("setProfile(member"))errors.push("the room does not save display names or profile pictures");
if(!html.includes('id="callsImageButton"')||!html.includes('id="callsEmojiButton"')||!callsJs.includes("prepareChatImage")||!callsJs.includes("openEmojiPicker"))errors.push("Seuss Calls image sending or the composer emoji picker is missing");
if(!callsRoom.includes("sendImage(member")||!callsRoom.includes("historyTransportMessage")||!callsRoom.includes("imageMax"))errors.push("the room does not store images or serve them lazily");
if(!callsCss.includes(".calls-msg-image")||!callsCss.includes(".calls-lightbox")||!callsCss.includes(".calls-media-loading"))errors.push("Seuss Calls image messages are unstyled");
if(!callsJs.includes('id="callsBackgroundInput"')||!callsJs.includes("prepareBackground")||!callsRoom.includes("cleanServerBackground")||!callsCss.includes("calls-server-bg"))errors.push("admins cannot set PNG server backgrounds");
if(!callsRoom.includes('"😮"')||!callsJs.includes('"😮"')||!callsRoom.includes("reactionEmojiMax: 12"))errors.push("Seuss Calls does not expose the expanded reaction emoji set");
if(!callsRoom.includes("headDevCode")||!callsRoom.includes("isHeadDevCode")||!callsRoom.includes("grantHeadDev"))errors.push("Seuss Calls room does not validate the Head Dev code");
if(!callsCss.includes(".calls-role-headdev"))errors.push("Seuss Calls Head Dev badge style is missing");
if(!callsJs.includes("switchCamera")||!callsJs.includes("cameraFacing")||!callsJs.includes("deviceCamera"))errors.push("Seuss Calls cannot switch between the front and back cameras");
if(!callsJs.includes("usableCamera")||!callsJs.includes("videoDeviceId")||!callsJs.includes("strict: true"))errors.push("Seuss Calls does not verify that a camera flip changed the camera");
if(!/state\.voice\.cameraFacing\s*=\s*"user"/.test(callsJs))errors.push("Seuss Calls does not start each call on the selfie camera");
if(!callsJs.includes("CONNECT_OPEN_MS"))errors.push("Seuss Calls has no websocket handshake timeout, so a stalled room can sit on Connecting…");
if(/!state\.minimized\s*&&\s*overlay\.classList\.contains\("hidden"\)\)\s*return/.test(callsJs))errors.push("Seuss Calls stops reconnecting while the dock is closed");
if(!callsJs.includes("diagnoseRoom")||!callsJs.includes("missing its Calls route"))errors.push("Seuss Calls does not explain a Worker without the Calls route");
if(!pagesWorkflow.includes("/calls/ws")||!pagesWorkflow.includes("check /wisp/ 426"))errors.push("The Pages workflow does not fail when the live Worker is stale");
if(!callsJs.includes("JOIN_WELCOME_MS"))errors.push("Seuss Calls can sit on Connecting… when a socket opens but the room never answers");
if(!html.includes('id="callsModMenu"')||!html.includes('id="callsBans"'))errors.push("Seuss Calls admin moderation controls are missing");
if(!callsRoom.includes("export class CallsRoom"))errors.push("calls-room.js does not export the shared room");
if(!/nameMin:\s*2/.test(callsRoom)||!/voiceMax:\s*8/.test(callsRoom))errors.push("Seuss Calls limits are missing from the shared room");
if(!arcadeWorker.includes("class CallsRoomServer")||!arcadeWorker.includes('pathname === "/calls/ws"'))errors.push("Cloudflare Worker does not serve the calls room");
if(!wranglerConfig.includes('"CALLS"'))errors.push("wrangler.jsonc does not bind the calls Durable Object");
if(!wranglerConfig.includes("CallsRoomServer"))errors.push("wrangler.jsonc does not declare the calls migration");
if(!devServer.includes("/calls/ws")||!devServer.includes('from "./calls-room.js"'))errors.push("server.mjs does not host the local calls room");
if(!readme.includes("Seuss Calls"))errors.push("README does not document Seuss Calls");
if(!callsCss.includes("#callsOverlay *"))errors.push("Seuss Calls styles are not scoped under the overlay");
if(!callsCss.includes("#callsOverlay [hidden]"))errors.push("Seuss Calls hidden controls can be overridden by theme styles");
if(/\.calls-/.test(monoCss))errors.push("mono.css reaches into Seuss Calls; the lobby must keep its own styles");
const adminHash=(callsRoom.match(/ADMIN_PASSWORD_HASH\s*=\s*"([a-f0-9]{64})"/)||[])[1];
if(!adminHash)errors.push("the admin password hash is missing from the room");
if(adminHash&&(html.includes(adminHash)||callsJs.includes(adminHash)))errors.push("the admin password hash is exposed to the browser");
if(!callsRoom.includes("ADMIN_PASSWORD_SALT")||!callsRoom.includes("pbkdf2Hex(password, ADMIN_PASSWORD_SALT"))errors.push("the admin password is not checked with a salted KDF");
if(!callsRoom.includes("adminEpoch"))errors.push("changing the admin password does not demote the old admin");
if(!callsRoom.includes("PBKDF2")||!callsRoom.includes("crypto.subtle"))errors.push("calls passwords are not hashed");
if(!callsRoom.includes("clientBans")||!callsRoom.includes("account.banned"))errors.push("Seuss Calls does not enforce account and browser bans");
if(!callsRoom.includes('role === "admin"')||!callsRoom.includes("announce"))errors.push("announcements are not admin-only");
if(!callsRoom.includes("timeoutUntil"))errors.push("Seuss Calls has no server-side mute");
if(!arcadeWorker.includes("saveCallsState")||!arcadeWorker.includes("loadCallsState"))errors.push("the Worker does not persist accounts, servers and bans");
if(/cf-connecting-ip/i.test(callsRoom))errors.push("Seuss Calls appears to ban by IP address");
if(!callsJs.includes("calls-admin")||!callsCss.includes(".calls-announcement"))errors.push("Seuss Calls admin or announcement UI is missing");
if(!callsCss.includes(".calls-mod-menu"))errors.push("Seuss Calls moderation menu is unstyled");
// BeamNG is a local 25 KB loader while its 52 GB pack set stays on one fixed
// Hugging Face dataset. The page must never fetch those packs directly; local
// runs and the deployed Worker both expose a path/range-restricted proxy.
const beamngRow=rows.find(row=>row.startsWith("{id:'beamng-drive'"));
if(!beamngRow||!beamngRow.includes("url:'./games/beamng/index.html'")||!beamngRow.includes("local:true")||!beamngRow.includes("openInTab:'./games/beamng/index.html'"))
  errors.push("BeamNG is not a local in-player game with an own-tab fallback in library.js");
let beamngPage="";
try{beamngPage=await fs.readFile("games/beamng/index.html","utf8");}
catch{errors.push("Missing local BeamNG page: games/beamng/index.html");}
if(beamngPage){
  if(!beamngPage.includes("approved-games/beamng/packs/"))errors.push("BeamNG does not use the Worker pack proxy");
  if(/huggingface\.co/i.test(beamngPage))errors.push("BeamNG page still points at Hugging Face directly");
}
if(!html.includes("Game could not start"))errors.push("Player does not surface a BeamNG WebGPU startup failure");
if(!arcadeWorker.includes("BEAMNG_PACK_ROUTE")||!arcadeWorker.includes("serveBeamngPack")||!arcadeWorker.includes("redirect: \"follow\""))
  errors.push("Worker has no BeamNG pack proxy with redirect-following range reads");
if(!arcadeWorker.includes("from \"./beamng-packs.mjs\"")||!arcadeWorker.includes("beamngRange")||!arcadeWorker.includes("A bounded byte range is required"))
  errors.push("Worker does not enforce the shared bounded BeamNG range policy");
if(!arcadeWorker.includes("did not honor the byte range"))
  errors.push("Worker accepts an upstream response that ignored the requested BeamNG Range");
if(!arcadeWorker.includes('Origin") === "null"'))
  errors.push("Worker does not allow direct file:// use of the BeamNG pack route");
if(!devServer.includes("beamngPacksRoute")||!devServer.includes("serveBeamngPack")||!devServer.includes("from \"./cloudflare/arcade/beamng-packs.mjs\""))
  errors.push("Local server has no BeamNG pack proxy using the shared policy");
if(!devServer.includes("A bounded byte range is required"))
  errors.push("Local BeamNG proxy does not require bounded ranges for binary packs");
if(!devServer.includes("did not honor the byte range"))
  errors.push("Local BeamNG proxy accepts an upstream response that ignored Range");
try{await fs.access(path.join("dist","games","beamng","index.html"));}
catch{errors.push("BeamNG page is missing from the Pages build");}
// CS2GO (3kh0's Three.js Counter-Strike 2 port) is built from a pinned upstream
// commit into dist/games/cs2go. Only the small client is published; game data
// streams from the author's public R2 bucket, whose release manifest the build
// checks. The upstream service worker and Steam endpoint need the origin root
// and a Bun server, so this copy drops the worker and turns Steam sign-in off.
{
  const cs2goRow=rows.find(row=>row.startsWith("{id:'cs2go'"));
  if(!cs2goRow||!cs2goRow.includes("url:'./games/cs2go/index.html'")||!cs2goRow.includes("local:true")||!cs2goRow.includes("openInTab:'./games/cs2go/index.html'"))
    errors.push("CS2GO is not a local in-player game with an own-tab fallback in library.js");
  try{
    const cs2goDir=path.join("dist","games","cs2go");
    const cs2goPage=await fs.readFile(path.join(cs2goDir,"index.html"),"utf8");
    const cs2goAssets=await fs.readdir(path.join(cs2goDir,"assets"));
    const cs2goJs=(await Promise.all(cs2goAssets.filter(name=>name.endsWith(".js")).map(name=>fs.readFile(path.join(cs2goDir,"assets",name),"utf8")))).join("\n");
    if(!cs2goPage.includes('src="./assets/')||/(?:src|href)="\/(?!\/)/.test(cs2goPage))
      errors.push("CS2GO page does not use relative URLs under the Pages subpath");
    if(!cs2goJs.includes("a.cs2go.3kh0.net/objects/"))
      errors.push("CS2GO client is not linked to the published asset release");
    if(!cs2goAssets.some(name=>/^basis_transcoder-.*\.wasm$/.test(name)))
      errors.push("CS2GO wasm texture transcoder is missing from the build");
    if(/register\([`"']\/sw\.js/.test(cs2goJs))
      errors.push("CS2GO still registers the upstream root-scoped service worker");
    if(!cs2goJs.includes("Steam sign-in uses the author"))
      errors.push("CS2GO copy does not explain that Steam sign-in is unavailable");
    if(await fs.access(path.join(cs2goDir,"sw.js")).then(()=>true,()=>false))
      errors.push("CS2GO publishes the unused root-scoped service worker");
  }catch(error){errors.push("CS2GO build is missing or unreadable: "+error.message);}
  if(!pagesWorkflow.includes("games/cs2go/index.html"))
    errors.push("Deploy check does not verify games/cs2go/index.html");
  if(!readme.includes("CS2GO"))
    errors.push("README does not document CS2GO");
}
if(errors.length){
  for(const error of errors)console.error("ROUTING CHECK FAILED:",error);
  process.exitCode=1;
}else{
  console.log("Routing audit passed: "+entries.length+" entries ("+localCount+" local, "+remoteCount+" proxied (CORS-enabled hosts direct, games via Wisp, movies via the Worker HTTP transport), "+directCount+" direct framed pages, "+newTabCount+" full-tab pages, "+externalCount+" links out; "+isolatedCount+" of these open top-level for isolation).");
  console.log(`Remote pages use Scramjet; CORS-enabled hosts such as pinned CDNs and the Surge hub are fetched directly, with the relay as fallback, and the fixed EmulatorJS or Unity pages are served from this site under games/. Gorilla Tag frames its publisher's complete build. No Render host remains.`);
  if(directCount)console.log(directCount+" entries are embedded directly; the catalogue labels any remaining publisher frame.");
  if(newTabCount)console.log(newTabCount+" entries open in a full tab, where isolation and engine requirements can work outside the player sandbox.");
  console.log("This checks routing and published files, not emulator gameplay or third-party asset availability.");
}
