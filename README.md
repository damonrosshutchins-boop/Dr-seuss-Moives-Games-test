# Seuss Cinema & Arcade

A curated movies-and-games dashboard with an embedded Scramjet 2.x player,
presented as a black-and-ivory editorial library.

## Monochrome edition

The Library, Seuss Search and Ares share one visual language in
`mono.css`: near-black layered surfaces, Josefin Sans display and body text,
hairline rules, square controls and grayscale imagery. Live clocks and poll
counts use a system tabular fallback so their proportional figures cannot shift
the layout every second. The password gate uses the same monochrome system in
`gate.js`. The old
Arctic, Liquid glass and Classic theme pickers and their stylesheets were
removed; the library now has a single design instead of a theme switcher.

- **Letter portal** — Settings → **Game launch** has a persisted `On` / `Off`
  switch (`seussLetterPortal`). When it is on, games and films that open in the
  player get a short typographic portal transition before the viewer appears;
  cards that must open a whole new tab skip it because the new tab takes focus.
  The effect honours `prefers-reduced-motion` and keeps a timeout so a throttled
  tab cannot leave the player stranded behind the overlay. Only one launch can
  own a transition, so a second press cannot open a different game behind the
  first one.
- **Search particles** — `seuss-search.html` draws a low-contrast particle field
  on `#monoParticles`, with slow drift, nearby constellation lines and a landing
  dispersion wave on entry, pointer movement and Home. Fast particles leave
  short wakes, and clicks send out a stronger burst. The effect stays on the
  new-tab view, respects reduced motion, pauses in a hidden tab, keeps the search
  form above the canvas and has a **Motion** switch in the footer.
- **Calls keeps its own stylesheet.** `mono.css` has no `.calls-*` selectors;
  `calls.css` still owns `#callsOverlay` and resets its children, while using
  the shared `--font` token so the lobby follows the same typography.

## GitHub Pages deployment

GitHub Actions builds the browser assets into `dist/` and deploys them to GitHub Pages on pushes to `main`.

1. In **Settings → Pages**, set **Build and deployment → Source** to **GitHub Actions**.
2. Check **Actions → Deploy Cinema Arcade to GitHub Pages** to see build/deploy results.
3. Visit https://damonrosshutchins-boop.github.io/Dr-seuss-Moives-Games-test/

The static site serves the Scramjet worker under the GitHub Pages repository path. The curated player's tunneled requests use the separately hosted Cloudflare Wisp endpoint
`wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/` by default. The 2v2 card instead names the public FreeWisp relay `wss://wisp.freewisp.org/`, the same relay Seuss Search v3 uses, because the Worker's TCP tunnel cannot reach Cloudflare-fronted 2v2.io. Search v3 is independent of that Worker: it defaults to FreeWisp and explicitly refuses `workers.dev` and `onrender.com` endpoints. The player fetches CORS-enabled hosts, including the Surge hub and several pinned CDNs, directly; only requests those hosts cannot serve go through the relay. A direct fetch puts the game host in the browser's network log; the relay is what keeps it out.

GitHub Pages cannot run a Wisp server, so pages a browser cannot fetch with CORS depend on a relay. For the curated player that relay is the Cloudflare Worker below; for Search v3 it is FreeWisp or a custom self-hosted Wisp server. The Surge hub publishes a project-wide CORS policy, so its proxied pages are fetched directly and the relay is only their fallback. Game pages Scramjet cannot carry (EmulatorJS, Unity and live-service pages) are published with this site under `games/`, and only their bulk data comes from the pinned source hosts; Gorilla Tag's current boolonx build is the exception, because that host serves its complete Unity player directly. Local pages such as Horizon and Rocket League stay in this repository because they need same-origin isolation.

## Firebase Hosting deployment

The same build can publish to Firebase Hosting at
`https://seuss-search-app.web.app` when a Google address is wanted instead of
GitHub Pages:

```bash
npm run build:pages
npx firebase-tools deploy --only hosting --project seuss-search-app
```

`firebase.json` publishes `dist/` and sends `sw.js` and every HTML page with
`Cache-Control: no-cache`, so a returning visitor picks up a new worker version
and a hashed asset name always exists in the release it asks for. `.firebaserc`
names the project. The root of this host is the same arcade as Pages, but cards
that call the Cloudflare Worker still allow only the GitHub Pages origin, so
those cards can refuse `https://seuss-search-app.web.app`. Seuss Search does not
use that Worker and runs here.

## Seuss Arcade on Google Apps Script

`appsscript/` holds a small Arcade that hosts its own games. Seven small games
are HTML files in the project, and the web app serves each one itself at
`https://script.google.com/macros/s/<ID>/exec?game=<id>`. Those games run from
code that ships with the project: there is no iframe around another site and no
external game host. Apps Script allows 50 MB per project, so the N64, GameCube
and Unity games stay on the site that hosts them, and the page links there.

The one big web port is Geometry Dash at `?game=geometrydash` (also
`geometry-dash` and `gd`). Its repository is 843 MB, so the project holds only
the official 83 KB loader page, `geometry-dash.html`, unchanged from
`web-ports/geometry-dash` `index.html` at commit
`8166f9fc671c81fc38c51b3e211523d61a82d37f` (SHA-256
`2b42b8c472c7f8da7cfe7637eb4e1251c841852e2012378d971b473046ce6034`).
`Code.gs` serves that page with `createHtmlOutputFromFile`, and the page streams
the game data from the official GitHub/jsDelivr copy pinned upstream. It needs
internet and a current Chrome or Edge. The first start downloads about 510 MB,
and there is no online play because this project has no relay. The picker
checks for WebAssembly JavaScript Promise Integration (JSPI), which the game
needs; if the visitor's browser lacks it, the card shows a note to open the page
in a current Chrome or Edge. The seven local games work in any current browser.

- `games.js` is the game table for the seven local games: id, file, name, blurb
  and controls. `Code.gs` routes `?game=<id>` to that file, and `index.html`
  builds the cards plus the separate big-game link. `shared.html` holds the
  shell, styles and sound helpers every local game includes. The games are
  Snake, Brick Breaker, Block Drop, 2048, Flap Hop, Paddle Duel and Minefield.
- `npm run check:appsscript` checks the table against the files, pins the
  Geometry Dash loader by size and SHA-256, checks its route, keeps the web app
  open to anyone without a Google sign-in (`ANYONE_ANONYMOUS`) and fails when a
  local game page uses an iframe or loads another site. `npm run test:appsscript`
  plays every local game in Chromium, checks the big-game link, checks that the
  no-JSPI warning shows when the browser lacks that feature, checks the phone
  layout and writes screenshots to `/tmp/seuss-arcade-shots`. It does not
  download Geometry Dash.
- Update it with `cd appsscript && npx @google/clasp push -f && npx
  @google/clasp update-deployment <deploymentId> --description "<note>"`.
  `.clasp.json` names the script and its deployment.
- The account needs the Apps Script API turned on at
  `script.google.com/home/usersettings`. The manifest publishes the page to
  anyone   without a sign-in, so a shared `/exec` link opens on another computer
  without a Google account; `check:appsscript` fails if the manifest's sharing
  fields change. Best scores stay in the browser's local storage.

## Password gate

Every entry page (`index.html`, `seuss-search.html` and `ares.html`) starts locked
and paints nothing behind the lock screen. `gate.js` is loaded in the head before
the page content, so there is no flash of the library. The shared password is
never stored in the repository: the file holds only its SHA-256 digest and the
browser stores that digest in `localStorage` once it is entered. A visitor who
has not entered the password sees no catalogue, no player and no library data.

The gate also owns the boot path: `index.html` and `seuss-search.html` route
their `?play=`, `?q=`, `?url=` and `?target=` hand-offs, and their relay warmup,
through `SeussGate.whenUnlocked(...)`, so a locked page never opens a frame or a
socket before the password is accepted. Every published top-level game page
under `games/<id>/` is gated at build time too, including pages no card names
(such as `sm64/start.html` and `meowdoku/Meowdoku.html`), so a direct
`/games/...` URL meets the same lock screen.

This is a client-side front door, not server-side access control: it keeps casual
visitors out, and anyone with the file can read the digest. It guards the entry
pages, not the relay's game routes or the raw files under `games/`; an exact
URL to those still works, which is inherent to static hosting. To change the
password, replace `PASSWORD_HASH` in `gate.js` with the SHA-256 of the new one
(`node -e "console.log(require('crypto').createHash('sha256').update('NEW-PASSWORD').digest('hex'))"`).

## Game hosting (Surge)

The 25 static game pages that used to stream from the relay live on
`https://seuss-arcade-hub.surge.sh/`, built from `games/*/index.html` and the
builder's table by `npm run build:surge` into the gitignored `surge-games/`
directory and published with:

```bash
cd surge-games
npx surge . seuss-arcade-hub.surge.sh
```

No game page under `games/` or built Surge page points at
`seuss-arcade-relay.damonrosshutchins.workers.dev`; `scripts/check-arcade-routing.mjs`
fails if one names it again. The remaining live-service and legacy cards go
through the Worker's `/approved-games/` and legacy routes, not `/mirror/`. The player sends every page through Scramjet where it can
run. Some hosts and engines cannot go through the game Worker at all:
Cloudflare-fronted sites (the Worker may not open sockets to Cloudflare's own
addresses) and EmulatorJS or Unity pages, whose workers Scramjet does not route.
Search v3 is not subject to that first limitation because its default relay uses
a different egress path. Those pages need a fixed document instead: the hub's
EmulatorJS and Unity launchers are published with this site and framed from
here, while the mirror's pages are published with this site under
`games/<slug>/`, so the player still frames the game itself.
Pinned third-party runtimes and fonts (jsDelivr, EmulatorJS, Google Fonts)
still load directly, because several engines will not run from anywhere else.
A publisher page that refuses both proxying and a stable frame (Wacky Flip) is
catalogued as a link out, not as an embedded card. The MCTM launcher
additionally answers with `X-Frame-Options: DENY` and
`frame-ancestors 'none'`, which no frame may override, so it uses a Worker
route. If a mirror ever stops answering, the player says so and links to the
game's own tab where it has one.

The large first-party builds, GTA 2 and Dispatch are published with this site
under `games/<slug>/`. Each page is the game's own entry document plus one
absolute `<base>` that points at the pinned directory carrying its build and
data, so the multi-hundred-megabyte builds stay on their existing hosts and
arrive with CORS. Paper Mario's page also carries a local isolation worker,
the one thing GitHub Pages cannot supply with a header. `npm run
build:mirror-site` regenerates those committed pages; the catalogue frames them from the arcade's own origin, so no card asks
`seuss-arcade-mirror.surge.sh` for a document.

A second Surge site, `https://seuss-arcade-mirror.surge.sh/`, stays published
as a browsable fallback; its Paper Mario page carries the same isolation
worker. `npm run build:mirror` builds it into the gitignored
`surge-mirror/` directory and publishes it with:

```bash
cd surge-mirror
npx surge . seuss-arcade-mirror.surge.sh
cd ..
npm run check:mirror
```

`npm run check:mirror` checks the committed `games/<slug>/` copies and the
published fallback pages. The EmulatorJS/Unity launchers, Toby Web and Happy
Wheels also stay on the Surge arcade hub as browsable copies; the catalogue
plays the five engine launchers and Toby from this site's own `games/` pages
and Happy Wheels through the proxy, so no card frames the hub. Those local
launchers run on the arcade's own origin, so their third-party engine code
executes with the arcade's storage and DOM access rather than in a cross-origin
frame, as this site's other locally hosted games already do. Paper Mario's page carries a local isolation worker, because GitHub Pages
cannot send the COOP and COEP headers its emulator needs; its entry scripts and 330 MB disc
still stream from the publisher named by its base. `scripts/surge-mirrors.mjs` is the one map the generator, the
fallback publisher and the routing audit share.

The curated player reaches a game through the path that works for each host:

- **Surge pages** use the relay's Epoxy transport, which completes the TLS
  handshake that libcurl cannot.
- **Pinned CDNs** (jsDelivr, GitHub raw, EmulatorJS, GitHub Pages) are fetched
  directly by the browser with CORS, because Cloudflare refuses the relay's own
  TCP tunnels to Cloudflare-fronted addresses.
- **Anything else** uses the relay's libcurl transport as before.
- **Cookie Clicker Mod Menu** plays the current file mirror at
  `https://plasma4.github.io/cookieclicker/` because the official page's
  Cloudflare challenge never completes through the relay. `sw.js` injects
  `assets/cookie-clicker-mod-menu.js` into that proxied document; the loader
  waits for `Game.ready`, installs the MIT-licensed Tatar Mod Menu from
  `SomeRandomFella/cookie-clicker-mod-menu`, opens it on boot and reports the
  result to the player. The proxy's ad-host block stays in force, and the
  card's fallback link opens the official page in its own tab. The build hashes
  the loader into the worker's query and the player client into the page's
  import, and the player promotes a waiting service worker, so a returning
  visitor picks up a changed build instead of a stale cached copy. On a fresh
  save the proxied page sets Cookie Clicker's language key to English before the
  game boots, so the language chooser does not cover the auto-opened menu; the
  player can change language in the game's Options. The mirror is an unofficial
  file host; Cookie Clicker is by Orteil and Playsaurus.

Scramjet carries the Minecraft clients, UwU, Happy Wheels and every ordinary
page in the catalogue. The EmulatorJS and Unity launchers on the Surge arcade
hub (Plants vs. Zombies DS, Mario Kart 64, Centipede and Tomb of the Mask) and
Toby Web are also published with this site, and their cards load those
same-origin copies, so no game frame asks the hub for a document. Zelda plays
in a proxied `.dev` frame: `/approved-games/zelda-oot/` on the arcade Worker
serves the launcher, streams the pinned EmulatorJS runtime and hands over the
two 32 MB game parts, so the browser never asks the CDNs for that game. The 11
first-party GitHub Pages builds, GTA 2 and Dispatch are served from this site's
own `games/<slug>/` pages, whose `<base>` points at the pinned GitHub Pages
directories. The same entry documents load from the same-site copy rather than
`seuss-arcade-mirror.surge.sh` or the publisher's page; the 13 page-type
engines' startup was checked, and Paper Mario's isolation, gate and disc
request were checked, but the multi-hundred-megabyte builds were not
downloaded and played end to end. Paper Mario's launcher is served here too and opens in a
full tab, where a local isolation worker supplies the COOP and COEP headers its
threads need; its entry scripts and 330 MB disc still stream from the
publisher named by its base. Wacky Flip's
Unity SDK will not run from the launcher, so its card is a link to the game's
own page rather than an embedded frame. Gorilla Tag (Web) is a direct publisher
frame too: its current boolonx host serves the complete Unity build, so the card
streams that page and its 260 MB of assets directly instead of using the old
split-part Surge wrapper.

Haste (Web Port) opens in its own tab. Its GitHub Pages page registers a
service worker that stitches the roughly 1.1 GB split Unity build and streaming
video files; a cross-origin player frame would not expose that worker, so the
card opens the page at its published origin instead. The first open is a large
download.

## Movie hosting

The four Movies cards play each service's own page through Scramjet, like the
other remote cards. They use the arcade Worker's HTTP transport instead of the
Wisp relay, because Cloudflare will not open a Wisp TCP socket to a
Cloudflare-held site, and all four movie services sit behind Cloudflare. The
route is `/http` on the arcade Worker:

- The player posts the destination URL, method and original request headers to
  the Worker. The Worker fetches the destination and streams its answer back.
- `Cookie` and `Set-Cookie` travel in encoded side headers because the browser
  hides them on `fetch()`; Scramjet's own cookie jar supplies the next request's
  cookies.
- The route carries each page's WebSocket too, by opening the destination socket
  with a fetch upgrade and bridging it to the player. Redirects keep their status
  and an absolute `Location`, so Scramjet can follow them.
- Only public `https` destinations are accepted. Private, loopback, link-local
  and bare IP addresses are refused, and the same origin allowlist as the Wisp
  route applies.

Each movie card names its service's own page and sets `http:true`, which starts
a Scramjet controller with the HTTP transport. The services' catalogues,
players, art and streams still come from their own hosts.

`https://seuss-movies.surge.sh/` remains a standalone Surge copy, built by
`npm run build:movies` into the gitignored `surge-movies/` directory and
published with:

```bash
cd surge-movies
npx surge . seuss-movies.surge.sh
cd ..
npm run check:movies
```

Each Surge page is a full-height frame around its service's route on the arcade
Worker (`/movies/shuttle/`, `/movies/projection/`, `/movies/movy/` and
`/movies/youshows/`). The Worker fetches the service's page, scripts, styles and
catalogue calls and rewrites them onto its own origin, and it carries Movy's
signed streams and Projection's chat socket. Each mirrored document answers with
`frame-ancestors` naming both the Surge page and the GitHub Pages arcade,
because browsers check every ancestor in the chain, plus loopback hosts for
local previews. A top-level visit to a mirror route is never restricted by the
directive. No card frames this copy now; it is kept as a browsable fallback and
as a check on the Worker's rewrite path.

`npm run check:movies` verifies the four published Surge pages and their
Worker routes: each route must return the expected service document, not a
stub or a challenge, and any framing policy it sends must name the Surge page
and the arcade that embeds it. A hardening that is in the repository but not yet
published, such as the Worker policy or the page's media delegation, is printed
as a deploy note instead of failing the check. The
**Movie mirrors** workflow runs it daily and whenever the mirror scripts or the
Worker change. It is deliberately separate from the Pages deploy: these are
other people's sites, so their outage must not freeze an unrelated release.

The Movies tab carries **ShuttleTV**, **Projection Studios**, **Movy** and
**YouShows**. Each card loads the service through the player; if the page does
not answer, the card offers the service's own page in a new tab. The site keeps
its longstanding **Seuss Cinema & Arcade** name; the retired first-party Cinema
page is not part of this catalogue. `scripts/movie-mirrors.mjs` is the one map
the builder, the catalogue audit and the published-page check share.

### Why the movie cards use the Worker HTTP transport

Tested on 2026-12-09: with a Wisp relay, the movie cards could not load.
FreeWisp, `wss://wisp.mercurywork.shop/` and
`wss://us-east.wisp.q13x.com/` failed at the TLS handshake (libcurl error 35,
Epoxy `tls handshake eof`) and the player showed "Unable to load game"; the
q13x relay was tested on Projection and YouShows only. With the arcade's own
Worker Wisp, Movy loaded its catalogue and ShuttleTV loaded its page frame but
not its cineflix player, while Projection and YouShows failed. The reason is
that Cloudflare refuses a TCP tunnel from one Cloudflare Worker to another
Cloudflare-held host, and the public relays' TLS is refused by these hosts.

The Worker's own `fetch()` can reach all four, so the HTTP transport route was
added and the cards moved onto it. Proxying the Surge document instead would
proxy its inner Worker frame too and fail; that page now stays a standalone
fallback.

Verified on 2026-12-09 against a local `wrangler dev` Worker and a local build of
the player. Each card reached its service through Scramjet and reported "Movie
site opened", with page titles ShuttleTV, Projection Studios, Movy and YouShows.
ShuttleTV and Movy also reached their watch pages. A redirecting address,
`https://movy.sx/`, arrived at `https://www.movy.sx/` and rendered there. A
public `Referer` from a watch page reached the destination unchanged; a referer
from the arcade itself falls back to the destination root. The route carried
cookies, answered a test WebSocket echo, refused an unapproved origin, refused a
loopback destination and answered a plain GET with 405. The live Worker needs
`npx wrangler deploy` (or the Pages workflow) before the deployed site can use
the route.

Live services cannot be copied, because their accounts, matchmaking and streams need
their own backend, so the arcade mirrors games instead: those cards frame a route on
the arcade's Cloudflare Worker, which fetches the page, its scripts and its API
calls and rewrites them onto that origin. No live-service *game* card's primary
route leaves the arcade for a Surge page or a new tab, and a service that sends
`X-Frame-Options` cannot break out of the player. The movie cards load their
publisher pages through Scramjet on the Worker HTTP transport, so they do not
depend on a Surge frame either; direct frames remain for publishers that refuse a
cross-origin frame, such as Gorilla Tag.

- **Games and publishers:** the Worker still carries `/approved-games/2v2/`,
  `/approved-games/needle/`, `/approved-games/dispatch/` and the MCTM legacy
  root. The 2v2 card now plays `https://2v2.io/` through Scramjet on the FreeWisp
  relay, so the player frame stays on this site instead of embedding the Worker's
  `.dev` page; the Worker route remains for the live mirror check. Those other pages either need
  a server rewrite to stay in a frame or load files that refuse cross-origin
  reads from a Surge origin. Happy Wheels plays through the proxy, and Toby Web
  and the EmulatorJS launchers load this site's own `games/` pages; the hub
  keeps a browsable copy but no card frames it directly.

- **Fallback:** when a mirror does not answer, the player says so and offers a
  link to the service's own page in a new tab.

The Crazy Games card opens the `games-site.github.io` catalogue through
Scramjet. Its index, tile grid and every game page share one GitHub Pages
origin, so the player's direct CORS path carries them and a chosen game starts
in the player without a relay round trip. Haha Games is gone because
`hahagames.com` sits behind Cloudflare: the relay cannot open TCP tunnels to
Cloudflare addresses, so that wrapper could only ever show its own empty
shell. The player header's fallback link opens the catalogue in its own tab.

Surge hosts the fallback game pages. The hub pages Scramjet can carry,
including Happy Wheels, are proxied; the hub's EmulatorJS and Unity launchers
and the former mirror pages are published with this site and loaded from here.
None of the cards navigates the tab. The builder also emits four live-service
launchers (Toby, Find The Needle and MCTM) that the cards no longer use;
their Worker routes are the live ones.

GitHub Pages cannot stream game files, so the pinned upstream and Surge hosts
above carry the content. Existing origin checks and destination restrictions are
enforced inside the Worker and in the player allowlist.

## Cloudflare deployment

Everything that used to run on Render now runs on one Cloudflare Worker in
`cloudflare/arcade/`:

- `worker.mjs` serves `/approved-assets/*` and `/approved-games/*` from the same
  pinned, path-restricted upstreams the Node service used, plus the Wisp v1 relay
  on `/wisp/` (Durable Object over `cloudflare:sockets`).
- `wrangler.jsonc` holds the Durable Object binding and the origin policy
  (`ALLOWED_ORIGINS`, `ALLOW_PRIVATE_IPS`, `ALLOW_DIRECT_IP`).

```bash
cd cloudflare/arcade
npm install
npx wrangler deploy
```

The deployed URL is `https://seuss-arcade-relay.damonrosshutchins.workers.dev`;
`/health` reports liveness and `/wisp/` is the relay endpoint. The Pages workflow
deploys the Worker too when a `CLOUDFLARE_API_TOKEN` secret is configured.
`server.mjs` and `render.yaml` stay in the repository as the older local Node
server, but the published arcade no longer calls Render, and
`scripts/check-arcade-routing.mjs` fails the build if a `*.onrender.com` URL
returns or if Seuss Search names a Workers/Render relay endpoint.

## Seuss Calls

The **💬 Seuss Calls** button in the navigation opens a Discord-style workspace: a
server rail with the Seuss Lounge and custom servers, each with text,
announcements and voice channels, plus a member list grouped into Admin and
Online. The `—` button (or Escape) minimizes it to the bottom-right dock
without dropping the WebSocket or the voice call; new messages count as unread
until it is restored. The dock's ✕ closes the lobby; leaving voice is separate.
The **PiP** button toggles Document Picture-in-Picture on Chrome/Edge desktop
builds that support it, which keeps Seuss Calls above other tabs. Electron is
excluded because its advertised PiP API can throw and unload the opener; it and
other browsers keep the same-origin popup. **Dock** moves the lobby back into the
page and closes either kind of floating window. The bottom-right grip drags a
normal popped-out window (and the in-page window). Chrome's Document PiP allows
one programmatic resize per user gesture, so its grip offers Compact, Medium and
Large sizes, while the PiP window border can still be dragged freely. The
floating window's size is remembered for the next PiP or popup session.

### Direct messages home

Seuss Calls opens on a Friends page, built from the Discord friends screen: a
**Friends** button and a **Direct messages** list in the sidebar, tabs for
Friends, Online and All, a search box, and **Add friend**. Clicking a
conversation or a person opens the private chat. The room sends the inbox with
the welcome, so a new message moves its conversation to the top without a
reload.

The voice stage carries a camera and a screen at the same time. When someone
shares a screen with the camera on, every viewer sees the screen as a large
window and the camera as a small window in its corner. The ⛶ button on the
screen tile shows the same pair in fullscreen. Stopping the screen keeps the
camera on, and stopping the camera keeps the screen. An older client that sends
one video track still works: its lone stream shows as a screen when that client
reports a screen share.

### Accounts

Pick a username (2–24 characters) and a password (at least 6 characters). The
password claims the name and is required for every account: only that password
(or the session token this browser keeps) can use it again. Usernames are unique
and compared case-insensitively, so `Ada` and `ada` reach the same account; a
second account cannot take a name that already exists. The optional **extra
code** under the password is the site owner's access code. It is checked by the
server against `SUPERADMIN_PASSWORD` and is never stored as the account
password; a valid code makes the account a superadmin, while the password alone
does not. The room keeps up to 120 accounts and 50 people online; when they fill,
the least recently seen account without a custom-server membership is reclaimed
for the new signup, so a full room cannot permanently close its doors. The power
button in the user panel signs out and lets someone else pick a name. Accounts,
server memberships and servers you own are stored on the room server; signing
back in with the same username and password restores the server rail, owned
servers, memberships, ranks, profiles and each server's recent history.

Announcements are restricted to admins. The account claimed with the admin
password becomes an admin: it gets the badge, the gold name, the announcement
composer and a `⋯` moderation menu on every other member. Changing the admin
password demotes the old admin the next time that account joins.

- **Mute** times an account out for 10 minutes. The mute follows the account
  across reloads and tabs, and they cannot chat, join voice or post announcements
  until an admin removes it.
- **Kick** disconnects every tab of that account and browser; they can rejoin with
  the same account.
- **Ban** blocks the account and the random browser id kept in localStorage, so a
  reload or picking another name in the same browser stays blocked. There are
  deliberately **no IP or hardware bans**: a different browser with a new name is
  a new person to this room. An admin cannot moderate their own account or
  browser, so a second tab cannot lock the last admin out. The list holds 60 bans;
  when it is full, a new ban is refused rather than silently orphaned. Admins can
  unban from the member list.

Clicking anywhere on a member row opens that member's card: display name,
accent colour, status and, if they set one, the profile description from **My
profile**. The card offers **Add friend** and **Message**, and the row is
keyboard-accessible (Enter or Space). Moderators keep a separate `⋯` button on
each row for mute, kick and ban, so opening a profile never starts a moderation
action. Ranking controls stay in the server settings; the owner and Head Dev
accounts remain protected from server-admin moderation.

### Profiles, friends and private messages

**My profile** stores a display name, picture, accent colour, status (40
characters) and description (160 characters, one line). Anyone who opens your
member card sees the description; it is stored with the account and restored on
the next sign-in.

**Add friend** sends a request rather than adding the person instantly. The
recipient gets a **Friend requests** button above the member list, where they can
accept or decline; asking someone who already asked you completes the
friendship both ways. Friends get a ★ beside their name. Open a friend's card
again to remove them: the button reads **Friends ★** and asks for confirmation.
The room keeps up to 100 friends and 50 pending requests per account.

**Message** opens a private conversation stored on the room server for that pair
only. History reloads whenever either side opens it, including after a reload,
and messages sent while the other person is offline are there when they next
open the conversation. Private messages use chat's 500-character limit and its
five-messages-per-four-seconds pace (counted separately from channel chat), and a
timed-out account cannot send them. The room keeps the
120 most recently active conversations with up to 60 messages each; when that
table fills, the conversation untouched longest is dropped.

### Servers

Create a server from the `+` in the rail. It starts with `#general`,
`📢 announcements` and a voice channel; owners and server admins can add up to
five more text channels (eight channels total), edit the server's name, icon,
colour and description, and
switch between invite-only and public discovery. Private servers do not appear in
Discover; their invite link looks like `?callsInvite=<code>#library`. Owners and
admins of a custom server can also upload a PNG server background: the browser compresses
it, the room stores it with the server, and it appears behind the chat for every
member. Owners can reset the invite, set a salted per-server admin code, and
delete the server.
Setting a new code or removing it demotes admins created by the previous code;
the owner and site admins keep their access. Only the owner or a site admin can
change the code. State written by an earlier build where an unclaimed guest
"owned" a server is migrated to the earliest claimed member; if none exists the
server is dropped, because that guest name could otherwise be claimed later.

The optional extra code at sign-in is the site owner access code. The server
checks it against `SUPERADMIN_PASSWORD`; the account password is a separate
credential. A valid code makes that account a superadmin in every server.
Superadmins can join private servers, cannot be muted, kicked or banned by
server admins, and keep their admin controls across servers. The code is stored
as a salted PBKDF2 hash, never as plaintext; set `SUPERADMIN_PASSWORD` as a
Worker secret or local environment variable, and leave it unset to disable the
option entirely. It is compared only on the server; per-server admin codes are
stored the same way, and repeated wrong guesses are rate-limited. Changing
`SUPERADMIN_PASSWORD` revokes superadmin sessions created with the old code once
the room picks up the new secret (a Durable Object update can be deferred), on
their next join or reconnect; a socket that is already open keeps its grant
until then.

A separate optional **Head Dev** code works the same way with its own
`HEAD_DEV_CODE` secret: entering it in the extra-code field marks the account
`HEAD DEV`, lists every server including invite-only ones, gives full admin
controls in servers the account does not own, and protects it from moderation.
The badge is cosmetic; the grant itself is stored and checked only on the
server. Head Dev does not need `SUPERADMIN_PASSWORD`, has its own salted hash
and epoch, and is revoked by changing `HEAD_DEV_CODE` once the room picks up the
new secret (a Durable Object update can be deferred), on the account's next join
or reconnect; an already-open socket keeps its grant until then. Leave
`HEAD_DEV_CODE` unset to disable it; there is no baked-in fallback.

Server owners can assign the **server admin** rank to a member from the member
menu, and remove it again. That rank is saved with the server membership, so it
survives reloads and reaches every tab of the account. A rank granted by the
owner cannot be changed by that server admin; a site admin can also promote or
demote members. The owner cannot be demoted. An owner's demotion also blocks
that account from reclaiming admin with the shared server code until the owner
promotes it again.

Owners and site admins can also make up to 20 **custom roles** for a custom
server. A role has a name, a badge of up to eight characters, a colour and a
chat text style (normal, bold, italic or bold italic); assigning one to a member
changes only that member's badge and message styling, never their powers. A
message keeps the role it was sent with, so assigning a role later affects new
messages while editing the role updates the badges already posted with it.
Role chat colours that would be unreadable on the dark chat surface fall back to
the normal text colour while keeping their bold or italic style. Server settings
lists each role with its member count and offers Edit and Delete; deleted roles
disappear from every member and message. Badges that could pass for a real rank
(`OWNER`, `ADMIN`, `SUPER`, `MOD`, `HEAD DEV`) are refused, including lookalikes
dressed up with full-width letters, zero-width spaces or punctuation.

In every text channel, `@all`, `@owner`, `@admin` and `@member` are rank
mentions. The server records the mention with the message, and the matching
rank sees the message highlighted. `@admin` includes owners and site admins;
`@member` is for accounts without an admin rank.

Set `ADMIN_PASSWORD` as a Worker secret (or an environment variable for
`server.mjs`) to rotate the admin password. Without it the room checks a salted
PBKDF2-SHA-256 hash baked into `calls-room.js`; set the Worker secret before
opening the room, because the committed default is public. The plain password
is never sent to the browser. Account passwords are salted and hashed the same
way (80,000 iterations), and the server stores only the hashes.

### Wiring

- The room server is the same Cloudflare Worker. `/calls/ws` is a WebSocket route
  backed by the `CallsRoomServer` Durable Object, which stores accounts, sessions,
  servers, membership, bans and each channel's recent messages in Durable Object
  storage. A reload or a Durable Object restart sees the same rooms.
- `calls-room.js` is the room itself: validation, flood limits, account auth,
  announcements, moderation, voice capacity and signal relay. The Worker's
  Durable Object and the local `server.mjs` (`/calls/ws`) both drive that module,
  so a laptop behaves like the published site. Local runs keep the room in memory,
  so restarting `server.mjs` clears local accounts and bans; the Durable Object is
  the persistent copy.
- Voice is WebRTC between the people in the channel (up to 8), with microphone
  audio plus an optional camera or screen share. The browser asks for a microphone on join; if
  permission is refused you join muted and can allow the microphone later. The
  camera is off until the camera button is pressed, so joining never asks for
  camera access. On Chromebooks (ChromeOS) the camera request prefers the
  front/selfie camera (`facingMode: "user"`) and falls back to any available
  camera if the hardware does not report a facing mode. A 🔄 button in the voice
  card and the minimised dock switches between the front and back cameras
  without renegotiating the call; it appears once the browser reports more than
  one camera, or while the count is unknown. The switch asks for the camera by
  its labelled device, then by any other enumerated device, and refuses a
  stream it cannot prove is a different camera, so it still works when the
  browser ignores `facingMode`. Seuss Calls does not record audio or video.
  The 🖥️ button shares the current tab, window or screen through the same video
  sender as the camera, so enabling one replaces the other without renegotiating.
  The sharing tab's browser chrome owns the stop-sharing control; the button and
  the member's 🖥️ badge also show who is sharing. Headphones (🎧) deafen locally
  and mute the microphone; unmuting also undeafens. Both controls are also in the
  minimised dock.
- The composer's 🗳️ button posts a poll in the current text channel: a question
  and 2–6 options. One vote per account; clicking your choice again removes the
  vote. Results are live for everyone, survive reloads with the message history,
  and the poll is removed with its message. Polls are text-channel only.
- Hover a message and press ＋ to add one of twelve reactions; counts and your
  own highlight update for everyone, and reactions are stored with the history.
- The composer's 🖼️ button attaches a PNG, JPG or WebP image. Large images are
  resized and encoded in the browser; messages can be image-only, a caption can
  accompany them, and clicking an image opens a full-size lightbox. Welcome
  payloads carry only an `hasImage` flag, so images load lazily when a channel is
  opened. The 🗑 action also wipes the stored image. A room-wide image budget
  trims the server holding the most image bytes first on a very busy room,
  leaving the message text in place with an "image expired" note.
- The composer's 😊 button opens a 36-emoji picker and inserts at the caret; the
  reaction picker uses the room's twelve-emoji allowlist.
- Hover a text-channel message for its action bar: ✎ on your own messages and
  🗑 on your own or, for server admins and owners, any message in their server.
  Edits happen inline (Enter saves, Escape cancels) and keep the message's place
  and reactions, with an "(edited)" marker. Deleted text and reactions are wiped
  before the tombstone is stored, so a restart never brings them back.
  Announcements are a separate broadcast view and keep their existing controls.
- The composer shows "X is typing…" for the current text channel. Typing is
  throttled server-side, never stored, and only sent to other members.
- 🎨 in the account card opens **My profile**: a display name, a compressed
  profile picture (PNG, JPG or WebP, cropped square), an accent colour and a
  40-character custom status (all saved to the account and shown to the server),
  plus compact message density and 24-hour timestamps (saved in this browser).
  The login name stays stable for passwords, moderation and server ownership;
  the display name and picture are cosmetic.
- The lobby is styled under its own `#callsOverlay` id, so the site's monochrome
  library styles cannot restyle it, and hidden controls stay hidden.
- Production needs the Worker deployed: the Pages workflow does it on push when
  `CLOUDFLARE_API_TOKEN` is set, and `npx wrangler deploy` in `cloudflare/arcade/`
  adds the `/calls/ws` route and its v4 Durable Object migration.
- `/calls/turn` on the Worker mints short-lived Cloudflare Realtime TURN
  credentials; the browser never sees the TURN key. It requires a signed-in
  Calls session, so an anonymous request cannot spend relay quota. Create a TURN key under
  **Cloudflare Dashboard → Realtime → TURN**, then set the two Worker secrets
  (`npx wrangler secret put TURN_KEY_ID` and `npx wrangler secret put
  TURN_KEY_API_TOKEN`). The same names work in `server.mjs`'s environment for a
  local test. The Worker caches credentials for 90 minutes and always includes
  STUN. If the key is absent, the room falls back to STUN only and the original
  "TURN relay may be needed" message still applies on restrictive networks.
  For a self-hosted coturn or another provider, set `TURN_ICE_SERVERS` to a JSON
  array of ICE-server objects (or `TURN_URL`, `TURN_USERNAME` and
  `TURN_CREDENTIAL`) instead of the Cloudflare key; the endpoint validates and
  serves those entries. Never put TURN credentials in `calls.js`.

## Compatibility

Service worker interception, content security policies, cross-origin isolation, and some game/video sites' embedded resources may cause incompatibilities. A successful build is **not** proof that each game or movie plays successfully. Only use media sources you have permission to access. This does not circumvent DRM or subscription requirements.



## Minecraft 26.3 Rust / Horizon

Selecting Minecraft 26.3 Rust (Horizon) in the Arcade automatically launches
the bundled standalone game, without requiring a user to import an HTML file.
The 45.6 MB authorized source file is committed as 12 versioned text chunks under
`games/horizon/parts/`. The Pages build reconstructs the exact
source bytes, verifies the supplied SHA-256 hash, and publishes
`games/horizon/play.html` (the chunks themselves are not published).
The separate loader installs a game-scoped service worker and navigates into
the same-site game page; this enables cross-origin isolation on GitHub Pages.
The game uses the browser's WebGPU runtime and local save storage.

Default play skips the game's ~355 MB optional sound archive.
The optional sound mode requests only pinned `parts.json` and 18 fixed
numbered sound chunks from raw GitHub at commit
`b21a7ae704b415182631429a7e71c797287661df`, so the relay is not contacted.

Build success does not guarantee playability on every WebGPU device.


## God of War: Ghost of Sparta (recompiled build published from this site)

The owner-supplied PSP build at `https://psp-web-damon.surge.sh/` is published
from this site under `games/gow-sparta/`: `index.html`, `index.js`,
`index.wasm.gz`, `index.data.gz`, `coi-serviceworker.js` and `gow-boot.js`,
about 14 MB in
total. The Arcade card opens `games/gow-sparta/index.html` in its own tab, so the
page is top-level and its service worker can answer with COOP/COEP and make it
cross-origin isolated; the recompiled game needs that for `SharedArrayBuffer`.
No file in the page points at the relay, so the address bar stays on this site.
`gow-boot.js` decompresses both archives itself when the browser has no
`DecompressionStream` (Firefox before 113), so the uncompressed `index.wasm` and
`index.data` variants (about 105 MB) are still not published, to stay inside the
GitHub Pages size limit.

The page also fails visibly instead of showing a black screen: when
`crossOriginIsolated` is false it draws a message explaining that the game needs
a normal window, because the isolation comes from a service worker that a
private window cannot keep. Firefox below 139 hides `navigator.serviceWorker`
there, and 139 and later expose it with nothing registered, so the check asks for
the registrations rather than trusting the object; when a worker is registered
but the page is still not isolated, the message says the COOP/COEP headers were
stripped in front of the site instead.

The copy above was taken once from the Surge source, and the published build no
longer contacts it. The relay keeps no PSP route now: `cloudflare/arcade/worker.mjs`
has no `gow-sparta` handler, rewrite or status probe, and the `audit-psp.yml`
workflow that tested that route was removed with it. A later change to this game
is a plain file copy into `games/gow-sparta/`.


## Rocket League (single-file shell, game data streamed from its own bucket)

The owner-supplied Google Drive file (`single-file.html`) is published as
`games/rocket-legue/index.html`, with `coi-serviceworker.js` and `port-by.mp4`
copied beside it and the gate line the build adds to its `<head>`. The file is
only the engine shell: its wasm, file index and 16 MB data blocks are fetched at
play time from the port's public R2 bucket,
`https://pub-b14bfbc58a3a4e4cadd0d6491f2db5dd.r2.dev/`, which answers with
`Access-Control-Allow-Origin: *`, so no multi-gigabyte game data enters the Pages
artifact.

The card names this site's own page (`./games/rocket-legue/index.html`) and opens
it in a new tab (`newTab`, `needsIsolation`): an iframe cannot be cross-origin
isolated, and the WebGPU build uses real wasm threads. `npm start` binds
`127.0.0.1` and serves the `games/` folder from `server.mjs`, so the page also
runs locally; GitHub Pages serves the same file live. The local run serves the
source page directly, so it does not carry the build's password gate. The
build-only local cards (`sm64`, `meowdoku`, ...) appear after
`npm run build:pages` has filled `dist/games`; set `HOST=0.0.0.0` only when the
LAN or a host really needs the server. `coi-serviceworker.js` supplies the COOP
and COEP headers on
a host that does not send them. The WebGPU build needs `memory64` and JSPI;
without a usable WebGPU adapter the page starts the cooperative WebGL 2 build,
which also needs JSPI. It runs in Chrome, Edge or Brave 137 and later (WebGPU); Firefox and browsers
without a usable WebGPU adapter get the slower WebGL 2 build. It shows its own
message on browsers without the wasm features it needs. First open downloads
several GB from the bucket.

On ChromeOS, or a device reporting 4 GB of RAM or two CPU cores, the page uses a
lighter profile: it renders at 85% of the device-pixel size (75% on a 4 GB or
two-core machine), capped at 1920x1080, and CSS scales the canvas to the window.
Desktop rendering is unchanged. `?lite=1` forces the profile, `?lite=0` disables
it, and `?res=WxH` still chooses an exact internal resolution. Add `?diag=1` for
a small overlay with the internal resolution, render scale, FPS and the memory
the browser reports. It is off by default; the FPS line shows — until the game
starts. The game reserves about 2 GB
for its wasm memory, so 8 GB is the practical minimum; a 4 GB machine may still
be closed by ChromeOS, and the lighter profile only reduces its GPU work there.

The page has no relay and no workers.dev host: its only remote address is the
bucket above. Online play stays off, because the live PsyNet config needs a real
Steam ticket.


## Minecraft 1.8 WurstX and Minecraft 1.8 Mods

Both cards name a self-contained page on the Surge hub and open it through
Scramjet. The hub publishes Surge's project-wide `CORS` policy, so Scramjet
fetches its pages directly and keeps the restricted Wisp relay as a fallback
instead of a requirement. This covers the page and its assets; the clients'
external multiplayer relays are separate and remain unwhitelisted. Scramjet carries the 16 MB WurstX shell and the
EaglerForge countdown page.

- **Minecraft 1.8 WurstX:** the port's `wurstx.html` (16,017,838 bytes) from
  `DhyeyTheEaglercrafter/WurstX-A-Ported-Hacked-Client` is published as one
  self-contained Surge page by `npm run build:surge`. The builder pins commit
  `c2632e45234d3226e5a591462d63b8e9b7b40944` and checks its SHA-256. The same
  pinned file backs the fixed `/approved-games/minecraft-18-wrust/index.html`
  relay route, which remains the server-side fallback.
- **Minecraft 1.8 Mods:** the EaglerForge shell is stitched from its pinned
  parts into one Surge page. It fetches four game chunks from jsDelivr at a
  fixed commit; those chunks total about 79 MB.

The original EaglercraftX client also contains external multiplayer relay
addresses and links; these are **not** implicitly proxied or whitelisted.
External network multiplayer may use direct game server connections or may be
unavailable. Successful deployment verifies the pages, not gameplay or
compatibility.


## Gamble With Your Friends (camzzz solo web port)

The Arcade card opens `games/gamble-with-your-friends/index.html` in the in-site
player. The Pages build fetches the upstream entry at pinned commit
`d7b3ac61ce6d2cb98e212dfa01ba0df413539a53` of
`Camzzz-vrgt/gamble-with-your-friends-web` and rewrites its loader, framework,
addressables and all 69 split parts to absolute URLs on jsDelivr at that same
commit. Only the small entry page is published; the ~1.2 GB Unity build streams
from jsDelivr, not the relay.

The compiled game data still contains dormant Mirror multiplayer client strings
(`api.diabolical.studio` REST and `wss`, plus `api.edgegap.com/v1/lobbies`), but
they are baked into the C# bundle, unused by this solo port, and that REST host
returns no CORS headers, so online play is not proxied and not available here.

The build fails loudly if the upstream entry page no longer matches the expected
69-part layout. A successful build and deploy verify that the entry page is
published, not that the Unity build plays on a given device.

## Buckshot Roulette (Godot 4 web export)

The Arcade card opens `games/buckshot/index.html` in the in-site player. The
Pages build publishes the upstream Godot entry page with a document `<base>`
pointing at jsDelivr commit
`f8a263b4da11c181e02e31086e5a5c8bc2dd1457` of
`Random-Red-Dude-809-4456/buckshot`; all 20 game files come from that pinned
path. The build is single-threaded (`GODOT_THREADS_ENABLED = false`), so it
needs no cross-origin isolation, and a live audit of the source found no
external hosts. ~594 MB is downloaded on first play.

A successful build verifies that the entry page is published, not that the
Godot build plays on a given device.

## BeamNG.drive

The user-supplied BeamNG loader is kept at `games/beamng/index.html` and
opened in the in-site player by its Arcade card. The page is local, but its pack
set is 52 GB, so the packs are not copied into this repository. Instead, every
pack read goes through a fixed proxy: `/approved-games/beamng/packs/` on the
Arcade Worker for the published site, and `/games/beamng/packs/` on the local
Node server. Both proxies accept only `boot`, `data` or `game` plus either
`index.bng` or a 16-character hexadecimal `.bin`, forward `Range`, and preserve
the upstream `206` so the loader never downloads a whole 21 GB part. Binary
parts require a bounded range no larger than 16 MiB; index files may be fetched
whole. The Worker follows Hugging Face's redirect to its CDN; the visitor cannot
choose a host or path. A page opened directly from disk (`Origin: null`) is
accepted only on this pack route, so the supplied file can use the same proxy.
Deploy the Worker before the Pages card is used, otherwise the pack route
answers 404. The loader needs WebAssembly JSPI and WebGPU; the supplied page
checks for JSPI and reports "no WebGPU access" when the browser cannot provide
an adapter. It starts loading as soon as the page opens.

## CS2GO (3kh0 Counter-Strike 2 browser port)

`scripts/cs2go.mjs` builds 3kh0's CS2GO client from pinned upstream commit
`43ceca09e45231f82c6359d9eadd75940ecf37d5` into `dist/games/cs2go/`
during `npm run build:pages`; the build job installs Bun 1.4.5 for it. CS2GO is
a Three.js/WebGL game written in TypeScript, not a WebAssembly engine (only its
KTX2 texture transcoder is wasm), so there is nothing to compile to wasm.
The upstream repository is about 14.6 GB because its asset tree lives in git,
so the Pages build fetches only the small client source with a sparse, blobless
checkout and keeps that asset tree out of this repository and artifact.

The published copy is about 15 MB. Its game data (maps, models, audio) streams
from the author's public R2 bucket at `https://a.cs2go.3kh0.net`, which serves
release objects with `Access-Control-Allow-Origin: *`. The build pins asset
release `248f252c0904c7f4720e27723bd8679f43d9028663166a871f11092146e9bcce`
and checks that the published release manifest matches the upstream
`manifest.json` SHA-256
`324ab5eb90a64de291f6c072274fa8ad1651b89868a016b6cdd2de98911cea9e` before
bundling, so a moved upstream `main` cannot change what the card runs. The
Arcade card (`cs2go`) opens the page in the player and offers an own-tab link;
the page also works directly at `games/cs2go/index.html`.

Three build-time edits adapt the client to a static subpath host:

- Vite `base` is `./`, so the page and its module workers load from
  `/<repo>/games/cs2go/assets/` rather than the origin root.
- The upstream service worker registers `/sw.js` and keys every cached file
  from the origin root, so it cannot install under a project subpath. This copy
  does not register it and drops the 6.8 MB `sw.js`; the browser HTTP cache still
  keeps the immutable R2 objects between visits, and storing the game for
  offline use is not offered.
- `/api/steam` needs the author's Bun server, which GitHub Pages cannot run.
  The page makes no Steam request at startup, and the sign-in button explains
  that Steam sign-in is unavailable; local skins and the offline mode against
  bots stay available. The author's online servers reject other origins, so the
  build removes them from the server list and the online panel asks for a custom
  server instead; online play works only with a server that accepts this site's
  origin.

The upstream project has no license file; the page keeps its credit comment
("Brought to you by 3kh0.net", fully open source at `github.com/3kh0/cs2go`).
First open takes a while because map and menu data download from the bucket.

## Browser ports published from this site

Five single-file launchers arrived as Google Drive files. Each one is committed
as `games/<slug>/index.html`, copied into the Pages artifact by
`scripts/build-pages.mjs`, and opened by its Arcade card in the in-site player.
The launcher is ours; the build it streams is the port's own, pulled from
jsDelivr at a pinned commit so a moved branch cannot change what a card runs.

| Card | Google Drive file | Port mirror (pinned) |
| --- | --- | --- |
| Stardew Valley (experimental) | `1GTZcUvZG_N3YUMDJkaBtl9NNPxVBA4HX` | `degloved-net/stardew-wasm@a664842` — 64 MB, or 540 MB with music |
| PolyTrack | `1RiKFln6IXKhEbtSRhxiCFaT1L8AkqoyV` | `StaticQuasar931/Polytrack-0.6.2@7acedab` |
| Gang Beasts (Single-File Port) | `17GISUZYcMKc0rj6CmJaxzJJXhCezIHmk` | `AlexBoops/GangBeast-WebPort@0a620ab` — 400 MB, stitched from parts |
| WorldBox | `1cz3OjkH-RPZQe85or2ABOeDkxKkzHkea` | `Shindo957-Official/worldfox@a553840` — its split manifest comes from GitHub first, see below |
| Meccha Chameleon | `1v-iTN2HvVYSiV9knR-pShd2G20AX4BA7` | `mynamescrax/gamesforaetheris@49d00bc` — 3.1 GB of packed game data |

Two more Drive files cannot be offered. `clustertruck.html`
(`1ypkPlIdUHKMF7p4m1udNNcD_2_yEISwX`) and `howtofish.html`
(`1wOAYB3QYeaQJBmhLWo-InxkaLvoz2LEy`) load their entire build from
`wasmdotrip/Clustertruck-Port` and `NotRexed/HowToFishPort`; both accounts no
longer exist (GitHub answers 404), so there is nothing to serve or stream.
Their cards in `library.js` point at `games/unavailable/index.html`, which says
so, and that page is the place to swap in a real launcher if the ports return.

WorldBox asks `Build/split-files.json` which files to fetch. jsDelivr answers
that manifest with a 403 once a repository passes its size limit on an edge, and
the page cannot fall back to `Build/WorldFox.data` because the repository only
publishes `.partNNN` pieces, so the page fetches the same pinned manifest from
`raw.githubusercontent.com` first and uses the CDN path only as a fallback.

Stardew Valley is the one port whose title screen was never seen: its .NET
runtime reported a crash during engine start on the machine this was checked
from, so its card is labelled experimental. PolyTrack, Gang Beasts, WorldBox
and Meccha Chameleon were each seen rendering a frame in the player.

## Cloudflare deploy

GitHub Pages deploys on push. The same workflow has a `cloudflare-deploy` job
that runs `npx --yes wrangler@4 deploy` in `cloudflare/arcade/` after Pages
succeeds, when the repository secret `CLOUDFLARE_API_TOKEN` is set. The token
needs the **Edit Cloudflare Workers** permission. Every push to `main`
therefore ships the Pages site and the Worker together; the job is skipped on
other branches.

Without the secret the job skips the deploy, and the route check that follows
fails the run when the live Worker is missing `/calls/ws` or `/wisp/`. That
check proves the routes exist, not that the Worker runs the latest
`calls-room.js`, so after changing the room deploy `cloudflare/arcade/`
yourself (or add the secret) before relying on the published site. The new
`/calls/ws` room then will not answer until `npx wrangler deploy` is run by
hand in `cloudflare/arcade/`; the Seuss Calls dock says so instead of waiting on
"Connecting…" forever. `ADMIN_PASSWORD`, `SUPERADMIN_PASSWORD` and
`HEAD_DEV_CODE` are separate Worker secrets and must be set before relying on
admin, owner and Head Dev access; otherwise the committed default admin hash is
used and the extra owner and Head Dev codes are disabled.

## Seuss Search v3

`seuss-search.html` and `search-client.js` are a search-driven browser on the same
Scramjet runtime as the player, but with no destination allowlist: they open any
public http(s) page the relay can reach. Queries start at DuckDuckGo's HTML
endpoint (`https://html.duckduckgo.com/html/?q=`), which returns a server-rendered
results page (its 202 status is normal and still carries results). If that engine
returns a bot check or the navigation fails, the page tries Bing, then Mojeek,
before reporting the failure. Anything that looks like a host opens directly.
The landing page is the dark editorial new-tab surface described above, with the
fixed particle field behind it; browsing hides the landing and shelf so the
proxied page gets the viewport.
The page is published by the Pages build, served by `server.mjs` at
`/seuss-search.html`, and linked from the library sidebar.

### Browser regression checks

`npm run test:search-browser` drives the real Search page in Chrome/Chromium
with a small local server and stubbed `browse()`/relay priming. It checks that
the 18-second boot watchdog does not fire early, that a successful boot stays
clear past that deadline, a `text/plain` relay failure, the retryable error card
for an unreachable host, Shorts-to-watch address normalization, the Josefin
Sans stack, a drawing landing particle canvas and the Home dispersion wave.
Install a browser with `npx playwright install chromium` if the machine has no
Chrome;
`PLAYWRIGHT_CHANNEL=chromium` forces the Playwright browser.

`npm run test:launch-browser` covers the direct game player with the same local
server and a stubbed Surge document: a failed probe that must not replace a
loaded frame, a frame that arrives after a failure, a frame that misses the
15-second deadline and then arrives, a probe that answers while the document
never loads (including closing the player while that request is pending), and a
shortened final deadline that becomes a visible failure before a late document
recovers it. The Pages workflow runs the transport checks and all three browser
checks (`test:search-browser`, `test:launch-browser`, `test:paper-coi`) before
deploying.

`npm run test:paper-coi` serves the real pages under the deployed repository
path and exercises both isolation paths: the page's own worker on a direct
visit, and the arcade's root `sw.js` before a card opens. It aborts the 330 MB
disc after the request, so it checks the isolation handoff and the local
document rather than gameplay.

Navigation is verified rather than assumed. Before each open the client probes
its Scramjet route, re-runs the controller handshake when the browser has stopped
the service worker, and retries once if GitHub Pages' 404 page arrives in place of
the proxy; a page that still fails is reported instead of being shown as loaded.
Links followed inside the proxied page update the address bar (the destination is
decoded from the frame's Scramjet prefix and stripped of Scramjet's own routing
parameters), and a navigation the page did not start — a result link, Back, or
Reload — gets the same route check and repair before a 404 is left on screen. The
current query is kept in `?q=` so a reload or a shared link reopens it.

Loading is designed to fail visibly instead of leaving a dead shell. A page module
that is blocked, throws, or never finishes leaves a fixed recovery notice with a
reload button after 18 seconds; it clears as soon as the real client is wired.
A direct destination hit by a timeout or lost relay route gets one automatic
retry, offline devices get an immediate explanation, and a direct card whose
reachability probe fails after its frame has already loaded keeps the page open
with a warning and fallback link instead of replacing a working game with a
failure. A frame that misses its first load deadline is reported as still
loading with a reload/own-tab escape, becomes a visible failure after another
45 seconds, and a page that arrives late replaces either state. An address
redirected through the proxy has its Scramjet query flags separated from the
destination's own query so the address bar cannot fold `$io` into a video id.
An in-page link that starts a navigation but never fires a load event is checked
for readiness and becomes the same retryable error card after 15 seconds; all
three search engines returning a bot check is shown as a retryable failure too.

YouTube Shorts and `youtu.be` links are normalized to the equivalent
`https://www.youtube.com/watch?v=…` page before they enter the proxy. Shorts
normally depends on a client-side redirect that can lose its destination query or
stop on the Shorts SPA; the watch page is the same video without that redirect and
plays with the proxied MediaSource stream.

### Why v2 showed SSL error 35 on Discord

That error came from libcurl (`Request failed with error code 35: SSL connect
error`), but the TLS failure was usually the relay, not Discord. A Wisp relay
carries raw TCP; the browser's libcurl or Epoxy client performs the TLS handshake
at the far end. A Workers-hosted relay cannot reliably open TCP sockets to
Cloudflare-fronted addresses, which includes Discord, so the socket closed before
TLS and libcurl reported code 35. v2 then made the symptom permanent: any Epoxy
request failure, including an aborted asset or a navigation the reader had already
left, switched the whole tab to libcurl and never switched back. One cancelled
image could force every later Discord request onto the engine with the incompatible
handshake.

v3 fixes both halves:

- It no longer uses a `workers.dev` or `onrender.com` relay for Search. The
  built-in endpoint is the FreeWisp community relay, whose operator explicitly
  routes Cloudflare-hosted sites through a VPC gateway with end-to-end TLS. A
  saved v2 Worker endpoint is ignored and removed from `localStorage`; custom
  endpoints on those two domains are rejected.
- `proxy-fallback.js` is now a per-destination router, not a one-way switch. It
  retries a failed safe request on the other engine, remembers which engine works
  for that host, never retries an aborted request, and tries the other engine once
  when a WebSocket handshake fails.

### Relays and proxy engines

The built-in relay is `wss://wisp.freewisp.org/`. It is a public service, not a
service this repository controls: it has per-IP session and daily transfer caps,
a two-hour session lifetime, no UDP, and only common TCP ports. Its operator asks
users not to abuse it. HTTPS destinations are still end-to-end TLS, but the relay
can see which hostnames a tab connects to, so do not treat an unfamiliar public
relay as private. A custom endpoint can be pasted under **Settings → Relay**; it
must be a `wss://` Wisp endpoint on a domain you control. On `localhost`, Search
defaults to the local Wisp server in `server.mjs` instead.

Each tab has two proxy engines behind one lazy router:

- **libcurl** is the first attempt in Auto and libcurl modes. It is compact and
  handles ordinary sites and assets well.
- **Epoxy** is a Rust/WASM TLS stack that catches handshakes libcurl's Mbed TLS
  build cannot finish. Auto loads it only after a failure; Epoxy mode starts it
  first and keeps libcurl as the reserve.

The router keeps a host preference for 30 minutes, and separates failures by
engine and host in the Connection Doctor. A navigation error is shown with the
likely cause (TLS, connect, timeout, relay) rather than a bare error number.

### Settings

The ⚙ button opens Settings on `seuss-search.html`:

- **Relay**: FreeWisp (built-in) or a custom `wss://…` URL. Stored as
  `seuss-relay`; applying reloads the page because the transport is bound to one
  endpoint at startup. Input is normalized on save and load: `https` becomes
  `wss`, and plaintext `ws`/`http` is accepted only on loopback. URLs with
  credentials, `workers.dev` hosts and `onrender.com` hosts are refused.
- **Proxy engine**: Auto, libcurl or Epoxy. Stored as `seuss-engine`; applying
  reloads so the controller starts with the chosen engine.
- **Connection speed**: pings every configured relay. A relay without a
  `/speedtest` endpoint simply reports throughput as unavailable.
- **Connection doctor**: shows the active engines, loaded modules, per-host
  fallbacks and the latest transport event. **Copy diagnostics** produces a
  text snapshot without cookies or page contents; **Clear engine memory** removes
  the per-host preferences for the current tab.
- **🎮 Library** in the top bar (and the brand mark, and the footer link) returns
  to the arcade catalogue.

### Local relay policy

`server.mjs` still serves a `/wisp/` endpoint on loopback for local Search work:

- `hostname_whitelist=null` and `port_whitelist=null`: any public host, any port.
  wisp-js tests these for truthiness, so an empty array blocks everything.
- TCP and UDP streams and direct-IP destinations are allowed.
- Private, loopback and reserved ranges stay blocked, so an open relay cannot be
  used to reach a self-hoster's LAN. Opt in with `WISP_ALLOW_PRIVATE_IPS=1`
  (and/or `WISP_ALLOW_LOOPBACK_IPS=1`).
- Browsers are origin-checked before the `/wisp/` socket is accepted.
- `/health` reports `restricted:false` and `relayOriginPolicy:"any-public-host"`.

`WISP_SEND_BUFFER`, `WISP_DNS_TTL` and `WISP_DNS_CACHE` tune the local relay's
send buffer and DNS cache. A hosted relay needs a process that stays alive and
allows outbound TCP: a small VPS, Fly.io, Railway or Koyeb. Serverless functions
are a poor fit because Wisp is one long-lived WebSocket per tab. The Cloudflare
Worker and `cloudflare/wisp-relay` remain available for the curated player and
Calls, but Search v3 neither defaults to them nor accepts a `workers.dev`
endpoint.

