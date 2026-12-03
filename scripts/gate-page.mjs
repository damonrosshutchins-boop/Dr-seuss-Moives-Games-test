import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Put the arcade's lock screen in front of one published HTML page. The build
// runs this over every top-level game entry; the Pages workflow runs it again
// on the optional Eaglercraft client, which it downloads after the build.
// Idempotent: a page that already loads gate.js is left alone.
export async function gatePage(file, { prefix = "../../" } = {}) {
  let html;
  try {
    html = await fs.readFile(file, "utf8");
  } catch {
    return false;
  }
  if (html.includes("gate.js")) return false;
  if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b[^>]*>/i, (tag) => {
      if (/\bclass\s*=/i.test(tag))
        return tag.replace(/\bclass\s*=\s*(["'])(.*?)\1/i, (match, quote, value) => `class=${quote}${value} seuss-gate-locked${quote}`);
      return tag.replace(/>$/, ' class="seuss-gate-locked">');
    });
  }
  // Two UGS pages have no opening <html> tag; add the class at runtime there.
  const tag = `<script>document.documentElement.classList.add("seuss-gate-locked")</script><script src="${prefix}gate.js"></script>`;
  if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, (head) => head + tag);
  else if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, (head) => tag + head);
  else if (/<body\b[^>]*>/i.test(html)) html = html.replace(/<body\b[^>]*>/i, (body) => tag + body);
  else if (/<html\b[^>]*>/i.test(html)) html = html.replace(/<html\b[^>]*>/i, (open) => open + tag);
  else html = tag + html;
  await fs.writeFile(file, html);
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/gate-page.mjs <published-html-file>");
    process.exitCode = 1;
  } else {
    console.log((await gatePage(file)) ? "Password-gated: " + file : "No gate needed or file missing: " + file);
  }
}
