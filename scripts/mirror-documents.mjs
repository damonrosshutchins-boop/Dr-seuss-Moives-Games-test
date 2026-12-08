// Shared rewriting for the game mirror pages. Surge gets a browsable fallback
// copy and the arcade publishes the same document under games/<slug>/; both
// are the game's own entry document with one absolute <base> that sends its
// relative URLs back to the pinned directory carrying the build and data.
//
// One page needs more: Paper Mario's emulator requires cross-origin isolation
// for its threads, and GitHub Pages cannot send COOP/COEP. Its entry registers
// the local coi-serviceworker before the emulator boots, so the isolation
// arrives from this site while the 330 MB disc still streams from the publisher
// named by the base.
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}
export function withSlash(url) {
  return url.endsWith("/") ? url : url + "/";
}
export async function fetchDocument(url, userAgent = "SeussArcadeMirror/1.0") {
  const response = await fetch(url, {
    headers: { "user-agent": userAgent },
    redirect: "follow"
  });
  if (!response.ok) throw new Error(url + " -> HTTP " + response.status);
  const text = await response.text();
  if (!text) throw new Error(url + " returned an empty document");
  return text;
}

// The isolation worker is a relative file next to the published page. Resolve
// it from the document, not from <base>, so it always comes from this site.
const COI_BOOT = `<script>window.coi={shouldRegister:function(){return!window.crossOriginIsolated}};(function(){try{if(window.crossOriginIsolated){sessionStorage.removeItem("seussCoiReload");return;}}catch(e){}try{var c=navigator.serviceWorker&&navigator.serviceWorker.controller;if(c&&c.scriptURL.indexOf("coi-serviceworker.js")>=0&&!sessionStorage.getItem("seussCoiReload")){sessionStorage.setItem("seussCoiReload","1");location.reload();return;}}catch(e){}var s=document.createElement("script");s.src=new URL("coi-serviceworker.js",location.href).href;document.head.appendChild(s);})()</script>`;

// The only rewrite a page needs. The site hosts the document; the pinned
// directory hosts everything the document names relatively. Root-relative
// attributes would leave the game directory, so they get the same origin.
export function mirrorDocument(html, entry) {
  const source = withSlash(entry.source);
  const injection = (entry.coi ? COI_BOOT : "") +
    `<base href="${escapeHtml(source)}">`;
  let out = html;
  if (/<base\b[^>]*>/i.test(out)) out = out.replace(/<base\b[^>]*>/i, injection);
  else out = out.replace(/<head\b[^>]*>/i, match => match + injection);
  out = out.replace(/(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/gi, "$1" + source);
  out = out.replace(/url\(\s*(["']?)\/(?!\/)/gi, "url($1" + source);
  if (entry.dropServiceWorker) {
    // A service worker script must be same-origin with its page; on a mirror
    // the game's own ./service-worker.js is on the source host, so the call
    // would only raise a rejected promise. The worker is an optional offline
    // cache.
    out = out.replace(
      /navigator\.serviceWorker\.register\(\s*['"]\.\/service-worker\.js['"]\s*,\s*\{[^}]*\}\s*\)\s*;?/,
      "/* cross-origin service worker omitted by the mirror */"
    );
  }
  return out;
}

// Fail the build rather than publish a page that would leave the mirror.
export function assertMirroredDocument(text, entry) {
  if (text.includes("seuss-arcade-relay") || text.includes("workers.dev"))
    throw new Error(entry.slug + " still names the retired Worker mirror");
  if (!text.includes(`<base href="${entry.source}">`))
    throw new Error(entry.slug + " has no mirror base");
  if (/(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/i.test(text))
    throw new Error(entry.slug + " still has a root-relative URL");
  if (entry.coi && !text.includes("coi-serviceworker.js"))
    throw new Error(entry.slug + " lost its isolation worker");
}
