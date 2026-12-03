import fs from "node:fs/promises";
import path from "node:path";
import { libraryVersion } from "./stamp-library-version.mjs";

// Build-time routing audit. Checks that catalogue links cannot accidentally
// bypass the restricted proxy, that local launchers were actually built, and
// that nothing still points at the retired Render service.
// This is not a browser gameplay test or a remote-server availability test.
const [html, libraryJs, client, arcadeWorker, searchPage, searchClient, politeness, cloak, aresPage, blobModule, gate] = await Promise.all([
  fs.readFile("index.html","utf8"),
  fs.readFile("library.js","utf8"),
  fs.readFile("proxy-client.js","utf8"),
  fs.readFile("cloudflare/arcade/worker.mjs","utf8"),
  fs.readFile("seuss-search.html","utf8"),
  fs.readFile("search-client.js","utf8"),
  fs.readFile("proxy-politeness.js","utf8"),
  fs.readFile("cloak.js","utf8"),fs.readFile("ares.html","utf8"),fs.readFile("blob-cloak.js","utf8"),
  fs.readFile("gate.js","utf8")
]);
const site="https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/";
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
const approved=new Set(
  [...client.matchAll(/"https:\/\/[^"]+"/g)].map(match=>match[0].slice(1,-1))
);
// The arcade's own Cloudflare mirror serves the sites Scramjet cannot carry:
// Cloudflare refuses the relay's sockets to its own addresses, and EmulatorJS or
// Unity workers are not routed by the proxy. Those cards are framed from a
// mirror route on this origin, so they need no Scramjet entry.
const relayHost="seuss-arcade-relay.damonrosshutchins.workers.dev";
// The eleven large first-party pages all have one fixed Worker route and one
// fixed upstream directory. Keeping the card id, route and origin in one map
// means a catalogue edit cannot quietly send a card back to GitHub Pages, and
// the Worker entries are checked against the same records rather than a second
// hand-kept list of snippets.
const firstPartyMirrors=new Map([
  ["karlson",{route:"/mirror/karlson/index.html",origin:"https://damonrosshutchins-boop.github.io/centipede-mirror/games/karlson"}],
  ["happy-sheepies",{route:"/mirror/happy-sheepies/index.html",origin:"https://damonrosshutchins-boop.github.io/centipede-mirror/games/happy-sheepies"}],
  ["sonic-exe",{route:"/mirror/sonic-exe/index.html",origin:"https://damonrosshutchins-boop.github.io/centipede-mirror/games/sonic-exe"}],
  ["slender",{route:"/mirror/slender/index.html",origin:"https://damonrosshutchins-boop.github.io/centipede-mirror/games/slender"}],
  ["tattletail",{route:"/mirror/tattletail/index.html",origin:"https://damonrosshutchins-boop.github.io/centipede-mirror/games/tattletail"}],
  ["jelly-drift",{route:"/mirror/jelly-drift/index.html",origin:"https://damonrosshutchins-boop.github.io/centipede-mirror/games/jelly-drift"}],
  ["deltatraveler",{route:"/mirror/deltatraveler/index.html",origin:"https://damonrosshutchins-boop.github.io/deltatraveler-mirror"}],
  ["thats-not-my-neighbor",{route:"/mirror/thats-not-my-neighbor/index.html",origin:"https://damonrosshutchins-boop.github.io/thats-not-my-neighbor-mirror"}],
  ["donottakethiscathome",{route:"/mirror/donottakethiscathome/index.html",origin:"https://damonrosshutchins-boop.github.io/donottakethiscathome-mirror"}],
  ["dead-plate",{route:"/mirror/dead-plate/index.html",origin:"https://damonrosshutchins-boop.github.io/dead-plate-mirror"}],
  ["undertale-yellow",{route:"/mirror/undertale-yellow/index.html",origin:"https://damonrosshutchins-boop.github.io/undertale-yellow-mirror"}]
]);
const relayRoutes=new Set(["/","/movies/shuttle/","/movies/movy/","/movies/projection/","/movies/youshows/","/approved-games/sillyos/","/approved-games/nowgg/","/approved-games/toby/","/approved-games/2v2/","/approved-games/needle/","/approved-games/happywheels/","/approved-games/dispatch/","/approved-games/rocketleague/","/mirror/surge-hub/plants-vs-zombies-ds/index.html","/mirror/surge-hub/mario-kart-64/index.html","/mirror/surge-hub/zelda-oot/index.html","/mirror/surge-hub/centipede-arcade/index.html","/mirror/surge-hub/tomb-of-the-mask/index.html","/mirror/papermario/index.html","/mirror/gta2/",...[...firstPartyMirrors.values()].map(({route})=>route)]);
const entries=rows.map(line=>({
  id:line.match(/^\{id:'([^']+)'/)?.[1],
  url:line.match(/url:'([^']+)'/)?.[1],
  openInTab:line.match(/openInTab:'([^']+)'/)?.[1],
  local:line.includes("local:true"),
  direct:line.includes("direct:true"),
  newTab:line.includes("newTab:true"),
  isolated:line.includes("needsIsolation:true"),
  external:line.includes("external:true")
}));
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
    return probe.protocol==="https:" && [...allowed].some(candidate=>host===candidate||host.endsWith("."+candidate));
  }catch{return false;}
};
const escapeRegExp=value=>value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const pageMirrorsSource=arcadeWorker.match(/const PAGE_MIRRORS\s*=\s*\[([\s\S]*?)\n\];/)?.[1]||"";
if(!pageMirrorsSource)errors.push("Worker PAGE_MIRRORS array not found");
for(const [id,mirror] of firstPartyMirrors){
  const entry=entries.find(candidate=>candidate.id===id);
  const expected=`https://${relayHost}${mirror.route}`;
  if(!entry)errors.push("First-party mirror card is missing: "+id);
  else{
    if(entry.url!==expected)errors.push(id+": first-party mirror card must use "+expected);
    if(!entry.direct)errors.push(id+": first-party mirror card must be framed directly");
  }
  const root=mirror.route.replace(/\/index\.html$/,"");
  const pair=new RegExp(`\\{\\s*root:\\s*"${escapeRegExp(root)}"\\s*,\\s*origin:\\s*"${escapeRegExp(mirror.origin)}"\\s*\\}`);
  if(!pair.test(pageMirrorsSource))
    errors.push(id+": Worker PAGE_MIRRORS entry is missing or does not match "+mirror.origin);
}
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
    if(url.protocol!=="https:" ||
       ![...allowed].some(candidate=>host===candidate||host.endsWith("."+candidate)))
      errors.push(entry.id+": remote destination is not on proxy host allowlist");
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
for(const [label,source,required] of [
  ["Viewer restricted remote launcher",html,["await openProxied(frame,x.url","frame.src=path.href","location.assign(localUrl.href)","if(path.origin!==location.origin)"]],
  // The front door: every entry page starts locked and loads the same gate. The
  // password itself never appears in the source, only its SHA-256 digest.
  ["Password gate on the arcade",html,["class=\"seuss-gate-locked\"","src=\"./gate.js\"","<noscript>","SeussGate?.whenUnlocked","whenUnlocked(()=>{"]],
  ["Password gate on the search page",searchPage,["class=\"seuss-gate-locked\"","src=\"./gate.js\"","<noscript>","SeussGate?.whenUnlocked","whenUnlocked(() => open(initial))","whenUnlocked(() => setTimeout"]],
  ["Password gate on the Ares page",aresPage,["class=\"seuss-gate-locked\"","src=\"./gate.js\"","<noscript>"]],
  ["Password gate client",gate,["seuss-gate-locked","seussGate","crypto.subtle.digest","PASSWORD_HASH","localStorage.setItem","window.SeussGate","seuss:unlocked","whenUnlocked","shieldKeys","form.requestSubmit()"]],
  ["Tab disguise on the arcade",html,["src=\"./cloak.js\"","id=\"cloakOpts\"","id=\"cloakButton\"","id=\"cloakPop\"","data-cloak=\"off\"","syncCloakButtons","href=\"./ares.html\"","id=\"cloakBlobFrame\"","sandbox=\"allow-scripts allow-popups allow-popups-to-escape-sandbox\""]],
  ["Tab disguise on the search page",searchPage,["src=\"./cloak.js\"","src=\"./blob-cloak.js\"","id=\"blobPillFrame\""]],
  ["Scramjet restricted Wisp client",client,["controller.createFrame(iframe)","frame.go(target.href)","wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/","Only approved games and movie destinations","browserLikeTransport","proxy-headers.js","politeTransport","proxy-politeness.js"]],
  ["Cloudflare relay policy",arcadeWorker,["isPrivateHost","connect({ hostname: host, port })","function denyOrigin","ALLOW_PRIVATE_IPS","const SELF_ORIGIN"]],
  // The search client navigates through a frame handle it owns, and a lost route
  // must be probed and repaired before the reader sees a static-host 404.
  ["Seuss Search v2 client",searchClient,["wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/",".go(target.href)","html.duckduckgo.com/html/?q=","Only http and https pages","browserLikeTransport","politeTransport","probeRouting","setupMessagePort","recoverFrame","normalizedRelay","SCRAMJET_PARAMS","frameDestination"]],
  ["Rate-limit politeness",politeness,["429","503","retry-after","politeTransport"]],
  ["Blank disguise full screen",cloak,["requestFullscreen","exitFullscreen","fullscreenchange","userActivation","focusIsInOwnFrame","FRAME_FOCUS_MS"]],
  // The blob:null tab only works if its launcher stays inside a sandboxed frame
  // without allow-same-origin, which is where a Blob URL comes out opaque.
  ["Blob:null cloak tab",cloak,["blobLauncher","SeussBlob.mount"]],
  ["Blob:null launcher module",blobModule,["shellDocument","launcherDocument","mount","URL.createObjectURL","blob:null","referrerpolicy=\"no-referrer\""]],
  ["Seuss Search v2 page",searchPage,["id=\"searchForm\"","id=\"relayOpts\"","id=\"toLibrary\"","search-client.js"]],
  ["Seuss Search relay choice",searchClient,["readRelay","writeRelay","seuss-relay","wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/"]],
  ["Cloudflare relay worker",arcadeWorker,["cloudflare:sockets","class WispRelay","wisp-1","ALLOW_PRIVATE_IPS"]],
  ["Pinned game routes",arcadeWorker,["emu-4.2.3","https://cdn.emulatorjs.org/4.2.3/data/","zelda-oot/rom.n64.part1","centipede/rom.zip","run2/Run2.swf","run2/ruffle.js","run2/4d882486fa9bfce731b9.wasm","run2/f7f28eb60b84863611ca.wasm","uwuclient/cluwuclient.html.part1","uwuclient/cluwuclient.html.part2","/approved-games/uwu-client/index.html","tomb-mask/UnityLoader.js","tomb-mask/totm.json","tomb-mask/totm.data.unityweb","tomb-mask/totm.wasm.code.unityweb","tomb-mask/totm.wasm.framework.unityweb","snow-rider/Build/UnityLoader.js","snow-rider/Build/SnowRider3D-gd-1.json","snow-rider/Build/SnowRider3D-gd-1.data.unityweb","snow-rider/Build/SnowRider3D-gd-1.wasm.code.unityweb","snow-rider/Build/SnowRider3D-gd-1.wasm.framework.unityweb.js","btd6Commit","gartenCommit","gartenFiles","/approved-assets/garten/","a82c94ea3e9a2f2cbc2e1d925007947134b4f156","repoHalloweenCommit","approvedRepoHalloweenFile","/approved-assets/repo-halloween/","edd5e11fae76bfe8966633f19a6e43935874a8b4","approvedBtd6Asset","/approved-assets/btd6/","9546494b3052e8e078fb28df7430ac35f42a8787"]],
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
  ["Projection Studios movie mirror",arcadeWorker,["MOVIE_ROUTE","MOVIE_ORIGIN","serveMovieApp","serveMovieSocket","movieRewrite","projection-studios.dogeeats531.workers.dev"]],
  ["Toby Web mirror",arcadeWorker,["TOBY_ROUTE","TOBY_ORIGIN","TOBY_API_ORIGIN","serveToby","tobyRewrite","themes-api.booksforschool.online"]],
  ["2v2.io mirror with ads blocked",arcadeWorker,["TWOV2_ROUTE","TWOV2_ORIGIN","serveTwoVTwo","twoVTwoRewrite","TWOV2_AD_BLOCK","content-security-policy"]],
  ["Mirror client-route routing",arcadeWorker,["siteFromReferer(request)","sec-fetch-mode","url.searchParams.has(\"_rsc\")","request.method === \"GET\"","const arcadeOwned = pathname.startsWith(\"/approved-\")"]],
  ["Movy data API mirror",arcadeWorker,["https://db.wecollege.net","/movies/movy/vendor-db"]],
  ["Fixed-origin game page mirror",arcadeWorker,["PAGE_MIRRORS","pageMirrorFor","servePageMirror","rewritePageMirror","safePageMirrorPath","pageMirrorHolds","https://seuss-arcade-hub.surge.sh","https://nostaligafun.pages.dev","https://m1stermo.github.io/gta2","cross-origin-opener-policy","cross-origin-embedder-policy"]],
  ['SillyOS desktop mirror',arcadeWorker,['sillyos: {','https://os.sillyprootsoda.com','root: "/approved-games/sillyos"','navPaths: ["/app/", "/games/", "/themes/"]','aliases: ["/uv/", "/baremux/", "/libcurl/", "/games/", "/api/", "/blocklist.js"]']],
  ['Rocket League relay mirror',arcadeWorker,['rocketleague: {','root: "/approved-games/rocketleague"','https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/games/rocket-legue','isolation: true']],
  ['Mirrored game gate and isolation',arcadeWorker,['serveGateAsset','pathname === "/gate.js"','GATE_TTL_MS','AbortSignal.timeout(5000)','if (html && site.isolation) {','out.set("cross-origin-opener-policy", "same-origin")','out.set("cross-origin-embedder-policy", "require-corp")','if (pathname === site.root) return Response.redirect','crossorigin="anonymous"']],
]){
  for(const snippet of required)if(!source.includes(snippet))errors.push(label+": missing "+snippet);
}
// Every game now loads through the Cloudflare Worker; the Render service is gone.
for(const [label,source] of [["arcade page",html],["player client",client],["search page",searchPage],["search client",searchClient]]){
  if(/onrender\.com/.test(source))errors.push(label+": still points at the retired Render service");
}
for(const name of await fs.readdir("games")){
  const file=path.join("games",name,"index.html");
  let source;
  try{source=await fs.readFile(file,"utf8");}catch{continue;}
  if(/onrender\.com/.test(source))errors.push(file+": still points at the retired Render service");
}
// No game may reach the retired relay. Launchers either keep their files on
// the same site or name one of the pinned mirrors: jsDelivr, EmulatorJS, GitHub
// raw, a game's own host, or the Surge mirror that hosts the de-relayed pages.
for(const name of await fs.readdir("games")){
  const file=path.join("games",name,"index.html");
  let source;
  try{source=await fs.readFile(file,"utf8");}catch{continue;}
  if(/seuss-arcade-relay\.damonrosshutchins\.workers\.dev/.test(source))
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
if(errors.length){
  for(const error of errors)console.error("ROUTING CHECK FAILED:",error);
  process.exitCode=1;
}else{
  console.log("Routing audit passed: "+entries.length+" entries ("+localCount+" local, "+remoteCount+" via restricted Wisp, "+directCount+" direct framed pages, "+newTabCount+" full-tab pages, "+externalCount+" links out; "+isolatedCount+" of these open top-level for isolation).");
  console.log("Remote pages use Scramjet; pinned CDNs use direct CORS, and Cloudflare or engine-hostile pages use a mirror route on the Worker. No Render host remains.");
  if(directCount)console.log(directCount+" entries are served by an arcade mirror route or are first-party builds; the catalogue labels any remaining publisher frame.");
  if(newTabCount)console.log(newTabCount+" entries open in a full tab, where isolation and engine requirements can work outside the player sandbox.");
  console.log("This checks routing and published files, not emulator gameplay or third-party asset availability.");
}
