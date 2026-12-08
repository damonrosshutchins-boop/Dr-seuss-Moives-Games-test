// The game page mirrors that used to live on the Cloudflare Worker's /mirror/
// routes. Each entry is one catalogue card and one fixed page:
//
//   host "mirror"  the game's entry document. The catalogue plays the copy
//                  published with this site at games/<slug>/index.html, built
//                  by scripts/build-site-mirrors.mjs; the same document is
//                  also published to https://seuss-arcade-mirror.surge.sh/
//                  by scripts/build-surge-mirror.mjs as a browsable fallback.
//   host "hub"     already published on https://seuss-arcade-hub.surge.sh/,
//                  where the page keeps its own document and loads code from
//                  its publisher or CDN
//
// Surge caps a project at 450 MB and 10,100 files, so the mirror publishes the
// game's entry document only. Every document gets an absolute <base> pointing
// at its pinned source directory, so its build and data still stream from the
// host that already carries them (GitHub Pages, the Surge hub, its own CDN).
// A "redirect" entry is one step of indirection for a page that must keep the
// publisher's own headers (cross-origin isolation for a threaded emulator).
//
// This map is the routing audit's source of truth as well: a catalogue row may
// not silently name the Surge mirror host, a different mirror host or a retired
// /mirror/ route.

export const MIRROR_ORIGIN = "https://seuss-arcade-mirror.surge.sh";
export const HUB_ORIGIN = "https://seuss-arcade-hub.surge.sh";

export const SURGE_MIRRORS = Object.freeze([
  // The large first-party GitHub Pages builds. Their pages are relative
  // (Build/, data/, js/) or name a "./" base, so the Surge copy only has to
  // send every relative URL back to the pinned directory.
  {
    id: "karlson", slug: "karlson", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/centipede-mirror/games/karlson/"
  },
  {
    id: "happy-sheepies", slug: "happy-sheepies", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/centipede-mirror/games/happy-sheepies/"
  },
  {
    id: "sonic-exe", slug: "sonic-exe", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/centipede-mirror/games/sonic-exe/"
  },
  {
    id: "slender", slug: "slender", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/centipede-mirror/games/slender/"
  },
  {
    id: "tattletail", slug: "tattletail", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/centipede-mirror/games/tattletail/"
  },
  {
    id: "jelly-drift", slug: "jelly-drift", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/centipede-mirror/games/jelly-drift/"
  },
  {
    id: "deltatraveler", slug: "deltatraveler", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/deltatraveler-mirror/"
  },
  {
    id: "thats-not-my-neighbor", slug: "thats-not-my-neighbor", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/thats-not-my-neighbor-mirror/"
  },
  {
    // Ren'Py registers ./service-worker.js for an optional offline cache. A
    // cross-origin registration is rejected, so the mirror removes that one
    // call; the game itself loads game.zip through the same <base>.
    id: "donottakethiscathome", slug: "donottakethiscathome", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/donottakethiscathome-mirror/",
    dropServiceWorker: true
  },
  {
    id: "dead-plate", slug: "dead-plate", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/dead-plate-mirror/"
  },
  {
    id: "undertale-yellow", slug: "undertale-yellow", host: "mirror", kind: "page",
    source: "https://damonrosshutchins-boop.github.io/undertale-yellow-mirror/"
  },
  {
    id: "gta2-browser", slug: "gta2", host: "mirror", kind: "page",
    source: "https://m1stermo.github.io/gta2/"
  },

  // The five EmulatorJS/Unity launchers are also published with this site, so
  // their cards load the same-origin games/<slug>/index.html copy and the
  // player never asks the hub for a document. The hub page stays as the
  // browsable fallback. Toby Web is served the same way, and Happy Wheels is
  // proxied; its page keeps its own document and loads code from the publisher.
  {
    id: "plants-vs-zombies-ds", slug: "plants-vs-zombies-ds", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/plants-vs-zombies-ds/"
  },
  {
    id: "mario-kart-64", slug: "mario-kart-64", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/mario-kart-64/"
  },
  {
    id: "zelda-oot", slug: "zelda-oot", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/zelda-oot/"
  },
  {
    id: "centipede-arcade", slug: "centipede-arcade", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/centipede-arcade/"
  },
  {
    id: "tomb-of-the-mask", slug: "tomb-of-the-mask", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/tomb-of-the-mask/"
  },
  {
    id: "dispatch", slug: "dispatch", host: "mirror", kind: "page",
    source: "https://dispatch.zaddy.space/",
    // The page reroutes its LFS files only when a fetch stays under the page's
    // own directory. With the mirror's base, `location.href` is the Surge page,
    // so point that check at the publisher the base already names.
    patch: [["new URL('./', location.href)", "new URL('./', document.baseURI)"]]
  },
  {
    id: "toby-web", slug: "toby", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/toby/"
  },
  {
    id: "happywheels", slug: "happywheels", host: "hub", kind: "page",
    source: HUB_ORIGIN + "/happywheels/"
  },

  // Paper Mario's emulator needs cross-origin isolation for threads, and the
  // publisher already sends COOP/COEP. A Surge copy would lose them, so the
  // mirror page is a single redirect that opens the publisher in the same
  // (full) tab; the card keeps newTab:true.
  {
    id: "paper-mario-ttyd", slug: "paper-mario-ttyd", host: "mirror", kind: "redirect",
    source: "https://nostaligafun.pages.dev/games/games-accualy/GC/PaperMarioTheThousandYearDoor_Data/index.html"
  }
]);

export function mirrorPageUrl(entry) {
  const origin = entry.host === "hub" ? HUB_ORIGIN : MIRROR_ORIGIN;
  return origin + "/" + entry.slug + "/index.html";
}

// Every fixed mirror document is also published with the arcade, so a card can
// frame it from this site instead of asking a second host for the document.
export const SITE_MIRRORS = Object.freeze(SURGE_MIRRORS.filter(entry => entry.host === "mirror"));

export function sitePagePath(entry) {
  return "games/" + entry.slug + "/index.html";
}
export function sitePageUrl(entry) {
  return "./" + sitePagePath(entry);
}
