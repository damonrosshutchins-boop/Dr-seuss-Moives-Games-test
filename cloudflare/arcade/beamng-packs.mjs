// BeamNG's loader streams fixed 8 MiB slices from a 52 GB dataset. Keep the
// path allowlist and Range ceiling in one place so the local server and the
// deployed Worker cannot drift apart.
export const BEAMNG_PACKS_ORIGIN = "https://huggingface.co/datasets/gjejma/cars/resolve/main/packs/";
export const BEAMNG_MAX_RANGE_BYTES = 16 * 1024 * 1024;

export function beamngPackFile(raw) {
  return /^(boot|data|game)\/(?:index\.bng|[0-9a-f]{16}\.bin)$/.test(raw) ? raw : null;
}

// Returns "" for no Range, the validated header for a bounded single range,
// and null for anything else. An open-ended or multi-range request could turn
// a 21 GB pack into a full download, so it is rejected before the fetch.
export function beamngRange(value) {
  if (value == null || value === "") return "";
  const match = /^bytes=(\d+)-(\d+)$/.exec(value);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (end < start || end - start + 1 > BEAMNG_MAX_RANGE_BYTES) return null;
  return value;
}
