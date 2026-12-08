// The movie services the arcade mirrors. Each card names one page on the Surge
// movie site, and each Surge page frames that service's route on the arcade
// Worker. The Worker is the part that fetches the service and rewrites its
// page, scripts and catalogue calls; the Surge page is the stable document the
// player can embed without touching the publisher's own host.
//
// The cards stay direct frames rather than Scramjet pages: the relay's TCP
// tunnel cannot reach Cloudflare (Projection, the Worker itself) or the
// Movy/Shuttle fronts, so proxying the Surge document would proxy its inner
// mirror frame too and fail. The Surge page and the Worker route are what make
// the service playable; the player embeds that pair directly.
//
// This map is shared by the builder, the catalogue audit and the published
// page check, so a new movie service is added in one place.

export const MOVIE_MIRROR_ORIGIN = "https://seuss-movies.surge.sh";
export const RELAY_ORIGIN = "https://seuss-arcade-relay.damonrosshutchins.workers.dev";
// The published arcade that embeds the Surge pages, and the library entry inside
// it. The Worker names the same origin as PAGES_ORIGIN in its frame-ancestors
// chain, so the builder and the published-page check read it from this map and
// the routing audit keeps the two copies equal.
export const ARCADE_ORIGIN = "https://damonrosshutchins-boop.github.io";
export const ARCADE_LIBRARY_URL = ARCADE_ORIGIN + "/Dr-seuss-Moives-Games-test/#library";
// The media features the player and each Surge page delegate to the mirror. The
// builder writes them into the page's iframe, and the routing audit checks the
// player's own frame against the same list, so the two levels cannot drift.
export const MOVIE_MEDIA_FEATURES = Object.freeze([
  "autoplay",
  "fullscreen",
  "encrypted-media",
  "picture-in-picture",
  "clipboard-write",
  "screen-wake-lock"
]);

export const MOVIE_MIRRORS = Object.freeze([
  {
    id: "shuttle",
    slug: "shuttle",
    name: "ShuttleTV",
    icon: "\u{1F3AC}",
    route: "/movies/shuttle/",
    origin: "https://shuttletv.pk/",
    bg: "linear-gradient(130deg,#4a4a4a,#a4a4a4)",
    blurb: "Movies and series from ShuttleTV, with its catalogue, cineflix players and artwork loading from ShuttleTV hosts."
  },
  {
    id: "projection",
    slug: "projection",
    name: "Projection Studios",
    icon: "\u{1F4FD}\u{FE0F}",
    route: "/movies/projection/",
    origin: "https://projection-studios.dogeeats531.workers.dev/",
    bg: "linear-gradient(130deg,#3d3d3d,#a2a2a2)",
    blurb: "Movies, TV, anime and manga, with its catalogue calls and watch-party chat on its own backend."
  },
  {
    id: "movy",
    slug: "movy",
    name: "Movy",
    icon: "\u{1F37F}",
    route: "/movies/movy/",
    origin: "https://www.movy.sx/",
    bg: "linear-gradient(130deg,#2b2f45,#7b5cff)",
    blurb: "Movies, series and anime, with its catalogue, art and streams staying on Movy hosts."
  },
  {
    id: "youshows",
    slug: "youshows",
    name: "YouShows",
    icon: "\u{1F4FA}",
    route: "/movies/youshows/",
    origin: "https://youshows.org/",
    bg: "linear-gradient(130deg,#232b3a,#5b77b8)",
    blurb: "Movies and TV with live channels and sports, with its catalogue and artwork loading from YouShows hosts."
  }
]);

export function movieMirrorUrl(slug) {
  return MOVIE_MIRROR_ORIGIN + "/" + slug + "/";
}

export function movieRouteUrl(movie) {
  return new URL(movie.route, RELAY_ORIGIN).href;
}
