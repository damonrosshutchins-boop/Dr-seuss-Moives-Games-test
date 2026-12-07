import assert from "node:assert/strict";
import {
  BEAMNG_PACKS_ORIGIN,
  BEAMNG_MAX_RANGE_BYTES,
  beamngPackFile,
  beamngRange
} from "../cloudflare/arcade/beamng-packs.mjs";

for (const file of [
  "boot/index.bng",
  "data/index.bng",
  "game/index.bng",
  "boot/0123456789abcdef.bin",
  "data/0123456789abcdef.bin",
  "game/0123456789abcdef.bin"
]) {
  assert.equal(beamngPackFile(file), file, "approved pack path: " + file);
}
for (const file of [
  "",
  "boot",
  "boot/",
  "boot/../game/index.bng",
  "../boot/index.bng",
  "other/index.bng",
  "boot/INDEX.BNG",
  "boot/0123456789ABCDEF.bin",
  "boot/0123456789abcde.bin",
  "boot/0123456789abcdef.bin/extra",
  "boot/0123456789abcdef.bng",
  "boot/index.bng?download=1"
]) {
  assert.equal(beamngPackFile(file), null, "rejected pack path: " + file);
}

assert.ok(BEAMNG_PACKS_ORIGIN.endsWith("/packs/"));
assert.equal(beamngRange(null), "", "no Range is allowed for index files");
assert.equal(beamngRange(""), "");
assert.equal(beamngRange("bytes=0-0"), "bytes=0-0");
assert.equal(beamngRange("bytes=0-8388607"), "bytes=0-8388607");
const maxEnd = BEAMNG_MAX_RANGE_BYTES - 1;
assert.equal(beamngRange("bytes=0-" + maxEnd), "bytes=0-" + maxEnd, "16 MiB is the ceiling");
for (const range of [
  "bytes=0-",
  "bytes=-1024",
  "bytes=0-1023,2048-3071",
  "bytes=10-5",
  "bytes=0-" + BEAMNG_MAX_RANGE_BYTES,
  "items=0-1023",
  "bytes=abc-def",
  "bytes=999999999999999999999-1000000000000000000000"
]) {
  assert.equal(beamngRange(range), null, "rejected Range: " + range);
}

console.log("BeamNG pack policy: " + BEAMNG_MAX_RANGE_BYTES / (1024 * 1024) + " MiB bounded ranges, path allowlist ok.");
