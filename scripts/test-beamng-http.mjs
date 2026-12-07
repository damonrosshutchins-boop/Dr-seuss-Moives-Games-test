import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const port = 10191;
const base = `http://127.0.0.1:${port}`;
const allowedOrigin = "https://damonrosshutchins-boop.github.io";
const pack = "/games/beamng/packs/boot/index.bng";
const binary = "/games/beamng/packs/boot/e196a0d70424f4df.bin";
let child;
let output = "";
try {
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const exited = new Promise(resolve => child.once("exit", resolve));

  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode != null) break;
    try {
      const response = await fetch(base + "/index.html");
      if (response.ok) { ready = true; break; }
    } catch {}
    await sleep(250);
  }
  if (!ready) throw new Error("local server did not start\n" + output.slice(-2000));

  const noRange = await fetch(base + binary);
  assert.equal(noRange.status, 416, "binary pack without Range must be refused");

  const openRange = await fetch(base + binary, { headers: { Range: "bytes=0-" } });
  assert.equal(openRange.status, 416, "open-ended range must be refused");

  const oversizedRange = await fetch(base + binary, { headers: { Range: "bytes=0-16777216" } });
  assert.equal(oversizedRange.status, 416, "range above 16 MiB must be refused");

  const invalidPath = await fetch(base + "/games/beamng/packs/boot/not-a-pack.txt");
  assert.equal(invalidPath.status, 404, "unapproved pack path must be refused");

  const preflight = await fetch(base + binary, {
    method: "OPTIONS",
    headers: {
      Origin: allowedOrigin,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "range"
    }
  });
  assert.equal(preflight.status, 204, "preflight must be allowed");
  assert.equal(preflight.headers.get("access-control-allow-origin"), allowedOrigin);
  assert.match(preflight.headers.get("access-control-allow-headers") || "", /range/i);

  const ranged = await fetch(base + pack, {
    headers: { Range: "bytes=0-1023", Origin: allowedOrigin }
  });
  assert.equal(ranged.status, 206, "a bounded index range must be 206");
  assert.equal(ranged.headers.get("access-control-allow-origin"), allowedOrigin);
  assert.equal(ranged.headers.get("content-range"), "bytes 0-1023/52178");
  assert.equal(ranged.headers.get("content-length"), "1024");
  const bytes = new Uint8Array(await ranged.arrayBuffer());
  assert.equal(bytes.length, 1024, "206 body must contain exactly the requested bytes");

  const nullOrigin = await fetch(base + pack, { headers: { Origin: "null" } });
  assert.equal(nullOrigin.status, 403, "the Node route must keep rejecting Origin: null");

  console.log("BeamNG HTTP proxy: 416 bounded-range guards, 404 path guard, CORS, 206 body ok.");
} finally {
  if (child && child.exitCode == null) {
    child.kill();
    await new Promise(resolve => child.once("exit", resolve));
  }
}
