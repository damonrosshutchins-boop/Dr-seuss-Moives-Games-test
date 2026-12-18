// CS2GO is 3kh0's browser port of Counter-Strike 2 (Three.js/WebGL, not a
// WebAssembly engine; only its KTX2 texture transcoder is wasm). Upstream is a
// monorepo with a 14.6 GB git asset tree, so GitHub Pages cannot host a copy of
// the repository. This helper checks out only the small client source at a
// pinned commit, builds the Vite client against the author's published asset
// release on Cloudflare R2, and returns the roughly 15 MB static folder for
// dist/games/cs2go/. The game data stays on the author's public bucket, which
// allows cross-origin reads (Access-Control-Allow-Origin: *).
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

export const CS2GO_COMMIT = "43ceca09e45231f82c6359d9eadd75940ecf37d5";
export const CS2GO_REPO = "https://github.com/3kh0/cs2go.git";
export const CS2GO_ASSET_ORIGIN = "https://a.cs2go.3kh0.net";
export const CS2GO_ASSET_RELEASE =
  "248f252c0904c7f4720e27723bd8679f43d9028663166a871f11092146e9bcce";
export const CS2GO_MANIFEST_SHA256 =
  "324ab5eb90a64de291f6c072274fa8ad1651b89868a016b6cdd2de98911cea9e";

// The asset folder and test suites are excluded; the build reads only the
// manifest and pipeline helper from packages/assets when ASSET_CDN_URL is set.
const SPARSE_PATHS = [
  "/apps/game",
  "/apps/server/package.json",
  "/packages/protocol",
  "/packages/simulation",
  "/packages/assets/manifest.json",
  "/packages/assets/pipeline.mjs",
  "/packages/assets/package.json",
  "/scripts/build-assets.mjs",
  "/scripts/service-worker.js",
  "/patches",
  "/package.json",
  "/bun.lock",
  "/bunfig.toml",
  "/turbo.json",
];

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function findBun() {
  const candidates = [
    process.env.BUN_BIN,
    process.platform === "win32" ? "bun.exe" : "bun",
    "bun",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 30000 });
      return candidate;
    } catch {
      // Try the next path.
    }
  }
  throw new Error("CS2GO build needs Bun 1.4 (https://bun.sh) on PATH or BUN_BIN set");
}

async function applyEdits(file, edits) {
  let source = await fs.readFile(file, "utf8");
  for (const [find, replace] of edits) {
    if (!source.includes(find)) {
      throw new Error(
        "CS2GO upstream changed at " + CS2GO_COMMIT + "; patch point missing in " + file + ": " + find.slice(0, 70),
      );
    }
    source = source.replace(find, replace);
  }
  await fs.writeFile(file, source);
}

async function checkPublishedManifest() {
  const url = `${CS2GO_ASSET_ORIGIN}/releases/${CS2GO_ASSET_RELEASE}/manifest.json`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) {
    throw new Error(`CS2GO asset release manifest unavailable (${response.status}): ${url}`);
  }
  const digest = sha256(Buffer.from(await response.arrayBuffer()));
  if (digest !== CS2GO_MANIFEST_SHA256) {
    throw new Error("CS2GO published asset manifest does not match the pinned upstream manifest");
  }
}

/**
 * Check one built CS2GO folder. The builder and the routing audit both call
 * this, so the subpath and copy invariants live in one place.
 */
export async function verifyCs2goBuild(destination) {
  const html = await fs.readFile(path.join(destination, "index.html"), "utf8");
  if (!html.includes("https://github.com/3kh0/cs2go") || !html.includes("3KH0.NET"))
    throw new Error("build lost the upstream credit line");
  if (!html.includes('src="./assets/') || /(?:src|href)="\/(?!\/)/.test(html))
    throw new Error("page does not use relative asset URLs for the Pages subpath");
  if (await fs.access(path.join(destination, "sw.js")).then(() => true, () => false))
    throw new Error("published copy still contains the unused root-scoped sw.js");
  const assets = await fs.readdir(path.join(destination, "assets"));
  if (!assets.some((name) => /^basis_transcoder-.*\.wasm$/.test(name)))
    throw new Error("build is missing its wasm texture transcoder");
  const files = [];
  let bytes = 0;
  let cdnLinked = false;
  let steamNotice = false;
  async function walk(folder) {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full);
      else {
        bytes += (await fs.stat(full)).size;
        files.push(path.relative(destination, full).replaceAll("\\", "/"));
        if (entry.name.endsWith(".js")) {
          const source = await fs.readFile(full, "utf8");
          if (source.includes("register(`/sw.js`") || source.includes('register("/sw.js"'))
            throw new Error("build still registers /sw.js");
          if (source.includes("a.cs2go.3kh0.net/objects/")) cdnLinked = true;
          if (source.includes("Steam sign-in uses the author")) steamNotice = true;
        }
      }
    }
  }
  await walk(destination);
  if (!cdnLinked) throw new Error("client is not linked to the published asset release");
  if (!steamNotice) throw new Error("copy does not explain that Steam sign-in is unavailable");
  if (!files.includes("index.html") || files.length < 10 || bytes < 10_000_000 || bytes > 40_000_000)
    throw new Error("output size is unexpected: " + bytes + " bytes");
  return { files, bytes };
}

/**
 * Build the pinned CS2GO client into <out>/games/cs2go and return a summary.
 * The temp checkout and Bun install live in the system temp folder and are
 * removed afterwards; only the built static files enter the Pages artifact.
 */
export async function buildCs2go({ out = "dist" } = {}) {
  const started = Date.now();
  const bun = findBun();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs2go-"));
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const git = (args, timeout = 300000) =>
    execFileSync("git", ["-C", dir, ...args], { env, stdio: ["ignore", "inherit", "inherit"], timeout });
  try {
    git(["init", "-q"]);
    git(["remote", "add", "origin", CS2GO_REPO]);
    git(["sparse-checkout", "init", "--no-cone"]);
    await fs.writeFile(path.join(dir, ".git", "info", "sparse-checkout"), SPARSE_PATHS.join("\n") + "\n");
    git(["fetch", "--depth=1", "--filter=blob:none", "origin", CS2GO_COMMIT]);
    git(["checkout", "--detach", "FETCH_HEAD"]);
    const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    if (head !== CS2GO_COMMIT) throw new Error("CS2GO checkout is " + head + ", expected " + CS2GO_COMMIT);

    const manifestPath = path.join(dir, "packages", "assets", "manifest.json");
    const manifestDigest = sha256(await fs.readFile(manifestPath));
    if (manifestDigest !== CS2GO_MANIFEST_SHA256) {
      throw new Error("CS2GO local manifest hash changed: " + manifestDigest);
    }
    await checkPublishedManifest();

    // A GitHub Pages project site serves the game under /<repo>/games/cs2go/,
    // not the origin root: make the built page use relative asset URLs.
    await applyEdits(path.join(dir, "apps", "game", "vite.config.ts"), [
      [
        'export default defineConfig({\n  publicDir: "../../packages/assets/public",',
        'export default defineConfig({\n  // GitHub Pages serves this copy from a subpath, not the origin root.\n  base: "./",\n  publicDir: "../../packages/assets/public",',
      ],
    ]);
    // The upstream service worker is registered at /sw.js and keys every cached
    // file from the origin root, so it cannot install under a project subpath.
    // Skip its startup registration; the browser HTTP cache still keeps the
    // immutable R2 objects between visits, and offline caching is not offered.
    // Also name the real cause when online play is chosen without a server:
    // this copy has no built-in servers (the author's reject other origins).
    await applyEdits(path.join(dir, "apps", "game", "src", "app.ts"), [
      ['import { startAssetCache } from "./asset-cache";\n', ""],
      [
        "startAssetCache();\n",
        "// The upstream service worker assumes the origin root; this subpath copy uses the browser cache.\n",
      ],
      [
        "    } catch (error) {\n      el(\"match-status\").textContent =\n        error instanceof Error ? error.message : \"Could not reach the server.\";\n      game.matchLoading = false;\n      return;\n    }",
        "    } catch (error) {\n      el(\"match-status\").textContent =\n        error instanceof TypeError\n          ? \"Add a custom server first.\"\n          : error instanceof Error\n            ? error.message\n            : \"Could not reach the server.\";\n      game.matchLoading = false;\n      return;\n    }",
      ],
    ]);
    // The author's online fleet (na1-cs/na2-cs.3kh0.dev) answers 403 "Origin
    // not allowed" to any other site, so remove those server choices and let
    // the online panel ask for a custom server instead.
    await applyEdits(path.join(dir, "apps", "game", "src", "home-menu.ts"), [
      [
        '<select id="match-server" aria-label="Server"><option value="wss://na1-cs.3kh0.dev/ws">na1-cs.3kh0.dev</option><option value="wss://na2-cs.3kh0.dev/ws">na2-cs.3kh0.dev</option></select>',
        '<select id="match-server" aria-label="Server"></select>',
      ],
      [
        "Choose the same server as your friends. Jump into a bot lobby, create a match, or enter a six-digit PIN and select GO.",
        "The author's servers do not accept games hosted on another site. Add a custom server below, then create a match or join with a six-digit PIN.",
      ],
    ]);
    // GitHub Pages cannot run the Bun server behind /api/steam. Do not call it
    // at startup, and tell the player why Steam sign-in is unavailable instead
    // of opening a popup that lands on a 404 page.
    await applyEdits(path.join(dir, "apps", "game", "src", "steam-account.ts"), [
      [
        "  const signIn = () => {\n    if (popup && !popup.closed) {",
        '  const signIn = () => {\n    if (!popup) {\n      status.textContent =\n        "Steam sign-in uses the author\'s server and is not available on this GitHub Pages copy. Local skins still work.";\n      return;\n    }\n    if (popup && !popup.closed) {',
      ],
      [
        '  if (result) {\n    url.searchParams.delete("steam");\n    history.replaceState(null, "", url);\n  }\n  void refreshSession(result);',
        '  if (result) {\n    url.searchParams.delete("steam");\n    history.replaceState(null, "", url);\n  }\n  if (result) void refreshSession(result);',
      ],
    ]);

    execFileSync(bun, ["install", "--frozen-lockfile", "--ignore-scripts"], {
      cwd: dir,
      env,
      stdio: ["ignore", "inherit", "inherit"],
      timeout: 300000,
    });
    execFileSync(bun, ["run", "--cwd", "apps/game", "build"], {
      cwd: dir,
      env: { ...env, ASSET_CDN_URL: CS2GO_ASSET_ORIGIN },
      stdio: ["ignore", "inherit", "inherit"],
      timeout: 600000,
    });

    const built = path.join(dir, "apps", "game", "dist");
    const destination = path.join(out, "games", "cs2go");
    await fs.rm(destination, { recursive: true, force: true });
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.cp(built, destination, { recursive: true });
    // The service worker is never registered by this copy, and it is 6.8 MB.
    await fs.rm(path.join(destination, "sw.js"), { force: true });

    const { files, bytes } = await verifyCs2goBuild(destination);
    console.log(
      `Bundled CS2GO client (${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB) at ` +
        `dist/games/cs2go/ from ${CS2GO_COMMIT.slice(0, 12)}; game data streams from ${CS2GO_ASSET_ORIGIN} ` +
        `(${((Date.now() - started) / 1000).toFixed(0)}s).`,
    );
    return { destination, files, bytes };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
