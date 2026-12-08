import { MOVIE_MIRRORS, MOVIE_MIRROR_ORIGIN, movieMirrorUrl, movieRouteUrl } from "./movie-mirrors.mjs";

// Published-page check for the Surge movie mirrors. It proves each mirror
// document is live, frames the right Worker route and is still frameable, and
// that the landing page links every page. It does not play a movie or test the
// services' own streams; that is a browser and publisher concern.
const errors = [];
const request = (url, method = "GET") => fetch(url, {
  method,
  redirect: "follow",
  headers: { "user-agent": "SeussCinemaMovieMirrorCheck/1.0" },
  signal: AbortSignal.timeout(30000)
});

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
  if ((response.headers.get("x-frame-options") || "").toLowerCase().includes("deny"))
    errors.push(movie.slug + ": Surge page forbids framing");
  const csp = (response.headers.get("content-security-policy") || "").toLowerCase();
  if (/frame-ancestors\s+'none'/.test(csp)) errors.push(movie.slug + ": Surge page forbids framing in its CSP");
  const routeResponse = await request(route, "HEAD").catch(error => ({ ok: false, status: String(error) }));
  if (!routeResponse.ok) errors.push(movie.slug + ": Worker mirror route answered " + routeResponse.status);
}

if (errors.length) {
  console.error("\nMovie mirror check failed:");
  for (const error of errors) console.error(" - " + error);
  process.exit(1);
}
console.log("Movie mirror check passed: " + MOVIE_MIRRORS.length + " Surge pages frame their live Worker mirror route.");
