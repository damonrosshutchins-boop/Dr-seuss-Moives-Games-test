// Shared rewriting for the game mirror pages. Surge gets a browsable fallback
// copy and the arcade publishes the same document under games/<slug>/; both
// are the game's own entry document with one absolute <base> that sends its
// relative URLs back to the pinned directory carrying the build and data.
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

// The only rewrite a page needs. The site hosts the document; the pinned
// directory hosts everything the document names relatively. Root-relative
// attributes would leave the game directory, so they get the same origin.
export function mirrorDocument(html, entry) {
  const source = withSlash(entry.source);
  const base = `<base href="${escapeHtml(source)}">`;
  let out = html;
  if (/<base\b[^>]*>/i.test(out)) out = out.replace(/<base\b[^>]*>/i, base);
  else out = out.replace(/<head\b[^>]*>/i, match => match + base);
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

export function redirectDocument(entry, arcadeUrl) {
  const target = escapeHtml(entry.source);
  const title = escapeHtml(entry.id);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Opening ${title} · Seuss Arcade</title>
<meta http-equiv="refresh" content="0;url=${target}">
<style>:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0c0f;color:#f3f0e8;font:15px/1.55 system-ui,sans-serif}a{color:#ffd166}.card{max-width:560px;padding:28px;border:1px solid #ffffff1f;border-radius:18px;background:#12141a}</style>
</head><body><main class="card"><p>Opening this game on its publisher, where its emulator gets the cross-origin isolation it needs…</p>
<p><a href="${target}">Continue now ↗</a></p><p><a href="${escapeHtml(arcadeUrl)}">← Back to the arcade</a></p></main>
<script>location.replace(${JSON.stringify(entry.source)});</script></body></html>`;
}

// Fail the build rather than publish a page that would leave the mirror.
export function assertMirroredDocument(text, entry) {
  if (text.includes("seuss-arcade-relay") || text.includes("workers.dev"))
    throw new Error(entry.slug + " still names the retired Worker mirror");
  if (entry.kind !== "page") return;
  if (!text.includes(`<base href="${entry.source}">`))
    throw new Error(entry.slug + " has no mirror base");
  if (/(\b(?:src|href|action|poster)\s*=\s*["'])\/(?!\/)/i.test(text))
    throw new Error(entry.slug + " still has a root-relative URL");
}
