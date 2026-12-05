// Chunked Durable Object storage for room snapshots. This uses a fake storage
// map so the encoding, generation cleanup and legacy fallback can be tested
// without a Worker runtime.
import assert from "node:assert/strict";
import { loadCallsState, saveCallsState } from "../cloudflare/arcade/calls-store.mjs";

const MAX_KEYS = 128;
const META_KEY = "callsStateMeta";
class FakeStorage {
  constructor() {
    this.values = new Map();
    this.maxKeys = 0;
    this.failManifestOnce = false;
  }
  async get(key) {
    if (Array.isArray(key)) {
      this.maxKeys = Math.max(this.maxKeys, key.length);
      assert.ok(key.length <= MAX_KEYS, "Durable Object get respects the 128-key limit");
      return new Map(key.map(item => [item, this.values.get(item)]));
    }
    return this.values.get(key);
  }
  async put(entries) {
    const keys = Object.keys(entries);
    this.maxKeys = Math.max(this.maxKeys, keys.length);
    assert.ok(keys.length <= MAX_KEYS, "Durable Object put respects the 128-key limit");
    if (this.failManifestOnce && keys.includes(META_KEY)) {
      this.failManifestOnce = false;
      throw new Error("forced manifest failure");
    }
    for (const [key, value] of Object.entries(entries)) this.values.set(key, value);
  }
  async delete(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    this.maxKeys = Math.max(this.maxKeys, list.length);
    assert.ok(list.length <= MAX_KEYS, "Durable Object delete respects the 128-key limit");
    for (const key of list) this.values.delete(key);
  }
  async list({ prefix = "" } = {}) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix)));
  }
}

const storage = new FakeStorage();
const payload = {
  version: 3,
  accounts: { owner: { name: "Owner" } },
  servers: { "s-test": { icon: "🚀", channels: [{ name: "general" }] } },
  // More than 128 chunks at the 90,000-character chunk size.
  history: Array.from({ length: 5000 }, (_, index) => ({ text: "message " + index + " 🚀".repeat(500) }))
};
await saveCallsState(storage, payload);
const meta = await storage.get(META_KEY);
assert.ok(meta && meta.chunks > 1, "large snapshots are split into chunks");
assert.ok(meta.chunks > MAX_KEYS, "the payload exercises multi-batch storage");
assert.equal(meta.version, 2);
assert.match(meta.hash, /^[a-f0-9]{64}$/, "the manifest carries a checksum");
for (let index = 0; index < meta.chunks; index += 1) {
  const chunk = storage.values.get(meta.prefix + index);
  assert.equal(typeof chunk, "string");
  assert.ok(new TextEncoder().encode(chunk).length < 128 * 1024, "each chunk fits the Durable Object value limit");
}
assert.deepEqual(await loadCallsState(storage), payload, "a chunked snapshot round-trips Unicode data");
assert.ok(storage.maxKeys > 1, "the fake storage observed batched operations");
assert.ok(!storage.values.has("callsState"), "the legacy single-value copy is removed");

const middleKey = meta.prefix + "1";
const middleChunk = storage.values.get(middleKey);
storage.values.delete(middleKey);
await assert.rejects(loadCallsState(storage), /chunk is missing/, "a missing chunk fails closed instead of truncating");
storage.values.set(middleKey, middleChunk);

const corruptKey = meta.prefix + "1";
const corruptChunk = storage.values.get(corruptKey);
storage.values.set(corruptKey, (corruptChunk[0] === "A" ? "B" : "A") + corruptChunk.slice(1));
await assert.rejects(loadCallsState(storage), /checksum/, "a corrupt chunk fails the checksum");
storage.values.set(corruptKey, corruptChunk);

const oldKeys = new Set(storage.values.keys());
storage.failManifestOnce = true;
await assert.rejects(saveCallsState(storage, { changed: false }), /forced manifest failure/, "a failed manifest is reported");
for (const key of storage.values.keys()) {
  if (key.startsWith("callsState:") && !oldKeys.has(key)) assert.fail("a failed manifest left orphan chunks: " + key);
}
assert.deepEqual(await loadCallsState(storage), payload, "a failed manifest leaves the previous snapshot readable");

const previous = meta;
await saveCallsState(storage, { changed: true });
assert.ok(!storage.values.has(previous.prefix + "0"), "saving a new generation removes the old chunks");
assert.deepEqual(await loadCallsState(storage), { changed: true });
assert.ok(![...storage.values.keys()].some(key => key.startsWith(previous.prefix)), "old-generation cleanup is complete");

storage.values.set("callsState:orphan:0", "orphan");
await saveCallsState(storage, { changed: true });
assert.ok(!storage.values.has("callsState:orphan:0"), "an abandoned generation is swept on the next save");

const legacyMeta = { version: 1, prefix: "callsState:legacy:", chunks: 1 };
storage.values.clear();
storage.values.set(META_KEY, legacyMeta);
storage.values.set("callsState:legacy:0", Buffer.from(JSON.stringify({ version: 2, history: [] })).toString("base64"));
assert.deepEqual(await loadCallsState(storage), { version: 2, history: [] }, "a version-1 chunked snapshot still loads");

storage.values.clear();
storage.values.set("callsState", { version: 2, history: [] });
assert.deepEqual(await loadCallsState(storage), { version: 2, history: [] }, "the old single-value state still loads");

console.log("chunked calls storage: ok");
