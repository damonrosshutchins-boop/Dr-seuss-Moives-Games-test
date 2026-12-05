// Durable Object storage for a Seuss Calls snapshot. A busy room outgrows the
// 128 KiB limit for one storage value, so the JSON is base64-encoded and split
// into bounded chunks under a generation prefix. Chunks are written first and a
// manifest is written last, so a failed save leaves the previous generation
// readable. The manifest carries a SHA-256 checksum and byte length; a missing
// or corrupt chunk is a hard error rather than silently truncated state.

const META_KEY = "callsStateMeta";
const LEGACY_KEY = "callsState";
const CHUNK_CHARS = 90000; // ASCII base64 characters, below the 128 KiB value cap.
const MAX_KEYS = 128; // Durable Object limit for one put/get/delete call.
const META_VERSION = 2;

function base64FromBytes(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function bytesFromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function chunkKeys(meta) {
  if (!meta || typeof meta.prefix !== "string" || !Number.isInteger(meta.chunks) || meta.chunks < 1) return [];
  return Array.from({ length: meta.chunks }, (_, index) => meta.prefix + index);
}

function batches(entries, size = MAX_KEYS) {
  const output = [];
  for (let index = 0; index < entries.length; index += size) output.push(entries.slice(index, index + size));
  return output;
}

async function putBatched(storage, entries) {
  for (const batch of batches(Object.entries(entries))) {
    await storage.put(Object.fromEntries(batch));
  }
}

async function deleteBatched(storage, keys) {
  for (const batch of batches(keys)) await storage.delete(batch);
}

// After a manifest succeeds, remove every older or abandoned generation. This
// also catches orphans left by an earlier save that failed after writing chunks.
async function sweepGenerations(storage, keepPrefix) {
  if (typeof storage.list !== "function") return;
  try {
    const listed = await storage.list({ prefix: "callsState:" });
    const stale = [...listed.keys()].filter(key => !key.startsWith(keepPrefix));
    if (stale.length) await deleteBatched(storage, stale);
  } catch {
    // Cleanup is best effort; the current generation is already durable.
  }
}

export async function saveCallsState(storage, payload) {
  const json = new TextEncoder().encode(JSON.stringify(payload));
  const base64 = base64FromBytes(json);
  const generation = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  const prefix = "callsState:" + generation + ":";
  const chunks = [];
  for (let offset = 0; offset < base64.length; offset += CHUNK_CHARS) {
    chunks.push(base64.slice(offset, offset + CHUNK_CHARS));
  }
  const previous = await storage.get(META_KEY);
  const entries = Object.create(null);
  chunks.forEach((chunk, index) => { entries[prefix + index] = chunk; });
  try {
    // Chunks first, manifest last: a failed save leaves the old generation
    // readable instead of pointing at a half-written snapshot. Every Durable
    // Object call stays at or below its 128-key limit.
    await putBatched(storage, entries);
    const meta = {
      version: META_VERSION,
      prefix,
      chunks: chunks.length,
      bytes: json.length,
      hash: await sha256Hex(json)
    };
    await storage.put({ [META_KEY]: meta });
  } catch (error) {
    // If the manifest did not commit, the new chunks are orphans. A read-back
    // avoids deleting a generation that actually became live despite an error.
    try {
      const current = await storage.get(META_KEY);
      if (!current || current.prefix !== prefix) await deleteBatched(storage, Object.keys(entries));
    } catch {
      // Leave cleanup to the next successful save.
    }
    throw error;
  }
  const stale = chunkKeys(previous);
  if (stale.length) {
    try { await deleteBatched(storage, stale); } catch { /* swept below */ }
  }
  await sweepGenerations(storage, prefix);
  // The single-value legacy copy would otherwise survive indefinitely. Once a
  // manifest exists, later saves cannot have created it again.
  try {
    if (!previous && await storage.get(LEGACY_KEY)) await storage.delete(LEGACY_KEY);
  } catch {
    // The current generation is already durable; keep it that way.
  }
}

export async function loadCallsState(storage) {
  const meta = await storage.get(META_KEY);
  if (meta) {
    const valid = (meta.version === 1 || meta.version === META_VERSION) &&
      typeof meta.prefix === "string" && Number.isInteger(meta.chunks) && meta.chunks > 0;
    if (!valid) throw new Error("Calls state manifest is invalid");
    const keys = chunkKeys(meta);
    const stored = new Map();
    for (const batch of batches(keys)) {
      const values = await storage.get(batch);
      for (const [key, value] of values) stored.set(key, value);
    }
    let base64 = "";
    for (const key of keys) {
      const chunk = stored.get(key);
      if (typeof chunk !== "string" || chunk.length === 0) throw new Error("Calls state chunk is missing");
      base64 += chunk;
    }
    const bytes = bytesFromBase64(base64);
    if (meta.version === META_VERSION) {
      if (!Number.isInteger(meta.bytes) || bytes.length !== meta.bytes) throw new Error("Calls state byte length does not match");
      if (typeof meta.hash !== "string" || await sha256Hex(bytes) !== meta.hash) throw new Error("Calls state checksum does not match");
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  return storage.get(LEGACY_KEY);
}
