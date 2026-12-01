import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

// GitHub Pages serves library.js with a 10-minute max-age, so a plain
// <script src="./library.js"> can keep an old catalogue alive in a browser
// after the HTML around it has already been refreshed. Stamping the file's
// content hash into the two pages that load it gives every changed catalogue a
// new URL, which bypasses that cache without renaming the file.
export async function libraryVersion(out = "dist") {
  const library = await fs.readFile(path.join(out, "library.js"));
  return createHash("sha256").update(library).digest("hex").slice(0, 12);
}

export async function stampLibraryVersion(out = "dist") {
  const version = await libraryVersion(out);
  for (const page of ["index.html", "seuss-search.html"]) {
    const file = path.join(out, page);
    const html = await fs.readFile(file, "utf8");
    // Also accepts an already stamped reference so re-running a build in the
    // same folder cannot append a second ?v= and break the match.
    const reference = /<script\s+src="\.\/library\.js(?:\?v=[0-9a-f]+)?"/g;
    const matches = html.match(reference) || [];
    if (matches.length !== 1)
      throw new Error(page + " must reference library.js exactly once, found " + matches.length);
    await fs.writeFile(
      file,
      html.replace(reference, '<script src="./library.js?v=' + version + '"')
    );
  }
  return version;
}
