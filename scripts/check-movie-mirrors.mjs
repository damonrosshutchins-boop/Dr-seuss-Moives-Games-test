import { MOVIE_MIRRORS, MOVIE_MIRROR_ORIGIN, ARCADE_ORIGIN, MOVIE_MEDIA_FEATURES, movieMirrorUrl, movieRouteUrl } from "./movie-mirrors.mjs";

// Published-page check for the Surge movie mirrors. It proves each mirror
// document is live, frames the right Worker route and is still frameable, that
// the Worker route is serving the service's page rather than an error or a
// challenge, and that the route still lets the whole document chain frame it.
// Browsers check frame-ancestors against every ancestor, not just the parent, so
// the Worker route has to name the Surge page and the arcade that embeds it. It
// does not play a movie or test the services' own streams; that is a browser and
// publisher concern.
const errors = [];
// A hardening that is in the repo but not yet published is reported without
// failing the check: the deployed Worker and Surge pages are separate releases.
const deployNotes = new Set();
const request = (url, method = "GET") => fetch(url, {
  method,
  redirect: "follow",
  headers: { "user-agent": "SeussCinemaMovieMirrorCheck/1.0" },
  signal: AbortSignal.timeout(30000)
});

// A page is only frameable when every ancestor it is nested under appears in the
// list, so a policy that names just the direct parent still leaves the nested
// route blank. These are the real ancestors, in order, plus loopback for local
// previews (the Worker mirrors add those themselves).
function framingProblem(response, allowedAncestors, label) {
  const xfo = (response.headers.get("x-frame-options") || "").toLowerCase();
  if (xfo && xfo !== "allowall") return label + ": X-Frame-Options " + xfo;
  const csp = (response.headers.get("content-security-policy") || "").toLowerCase();
  const ancestors = /frame-ancestors([^;]*)/i.exec(csp)?.[1]?.trim();
  if (!ancestors || ancestors.includes("*")) return "";
  const missing = allowedAncestors.filter((origin) => !ancestors.includes(origin.toLowerCase()));
  if (missing.length) return label + ": CSP frame-ancestors " + ancestors + " does not name " + missing.join(", ");
  return "";
}

const landing = await request(MOVIE_MIRROR_ORIGIN + "/").catch(error => ({ ok: false, status: 0, text: async () => String(error), headers: new Headers() }));
const landingBody = await landing.text();
if (!landing.ok) errors.push("landing page did not answer: HTTP " + landing.status);
else for (const movie of MOVIE_MIRRORS) {
  const href = "/" + movie.slug + "/";
  if (!landingBody.includes(href)) errors.push("landing page does not link " + href);
}

for (const movie of MOVIE_MIRRORS) {
  const pageUrl = movieMirrorUrl(movie.slug);
  let response;
  try {
    response = await request(pageUrl);
  } catch (error) {
    errors.push(movie.slug + ": " + error.message);
    continue;
  }
  const body = await response.text();
  const route = movieRouteUrl(movie);
  console.log(movie.slug + " " + response.status + " " + body.length + " bytes");
  if (!response.ok) errors.push(movie.slug + ": HTTP " + response.status);
  if (!/<iframe\b[^>]*\bsrc=["']/.test(body)) errors.push(movie.slug + ": page has no mirror frame");
  if (!body.includes(route.replaceAll("&", "&amp;"))) errors.push(movie.slug + ": page does not frame " + route);
  const iframeTag = /<iframe\b[^>]*>/i.exec(body)?.[0] || "";
  const iframeAllow = new Set((/<iframe\b[^>]*\ballow="([^"]*)"/i.exec(iframeTag)?.[1] || "")
    .split(";").map((token) => token.trim()).filter(Boolean));
  for (const feature of MOVIE_MEDIA_FEATURES) {
    if (!iframeAllow.has(feature))
      deployNotes.add("Surge mirror pages do not delegate " + feature + " yet; publish the rebuilt surge-movies directory.");
  }
  const pageFraming = framingProblem(response, [ARCADE_ORIGIN], "Surge page");
  if (pageFraming) errors.push(movie.slug + ": " + pageFraming);
  const csp = (response.headers.get("content-security-policy") || "").toLowerCase();
  const frameSrc = /frame-src([^;]*)/i.exec(csp)?.[1]?.trim();
  if (frameSrc && !frameSrc.includes("*") && !frameSrc.includes("https:") && !frameSrc.includes(new URL(route).origin))
    errors.push(movie.slug + ": Surge CSP frame-src does not allow " + new URL(route).origin);

  let routeResponse;
  try {
    routeResponse = await request(route);
  } catch (error) {
    errors.push(movie.slug + ": Worker route " + error.message);
    continue;
  }
  const routeBody = await routeResponse.text();
  console.log(movie.slug + " route " + routeResponse.status + " " + routeBody.length + " bytes");
  if (!routeResponse.ok) {
    errors.push(movie.slug + ": Worker mirror route answered " + routeResponse.status);
    continue;
  }
  const expectedOrigin = new URL(route).origin;
  const routeRoot = new URL(route).pathname.replace(/\/$/, "");
  const finalUrl = new URL(routeResponse.url);
  if (finalUrl.origin !== expectedOrigin || !(finalUrl.pathname === routeRoot || finalUrl.pathname.startsWith(routeRoot + "/")))
    errors.push(movie.slug + ": Worker route redirected to " + finalUrl.href);
  const type = (routeResponse.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("text/html")) errors.push(movie.slug + ": Worker route is not HTML (" + type + ")");
  if (routeBody.length < 5000) errors.push(movie.slug + ": Worker route returned a stub page");
  if (!routeBody.toLowerCase().includes(movie.name.toLowerCase()))
    errors.push(movie.slug + ": Worker route does not contain " + movie.name);
  if (/just a moment|enable javascript and cookies|attention required|cf-chl/i.test(routeBody.slice(0, 20000)))
    errors.push(movie.slug + ": Worker route returned a challenge or error page");
  const routeFraming = framingProblem(routeResponse, [MOVIE_MIRROR_ORIGIN, ARCADE_ORIGIN], "Worker route");
  if (routeFraming) errors.push(movie.slug + ": " + routeFraming);
  const routeCsp = (routeResponse.headers.get("content-security-policy") || "").toLowerCase();
  if (!/frame-ancestors/i.test(routeCsp))
    deployNotes.add("Worker routes send no frame-ancestors policy yet; deploy cloudflare/arcade/worker.mjs to activate it.");
}

if (deployNotes.size) {
  console.warn("\nMovie mirror deploy notes (not failures):");
  for (const note of deployNotes) console.warn(" - " + note);
}
if (errors.length) {
  console.error("\nMovie mirror check failed:");
  for (const error of errors) console.error(" - " + error);
  process.exit(1);
}
console.log("Movie mirror check passed: " + MOVIE_MIRRORS.length + " Surge pages frame live Worker routes serving their services and staying frameable.");
