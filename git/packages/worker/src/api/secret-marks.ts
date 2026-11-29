/**
 * Fills in `secret.readable` on whatever a repository's handler answers:
 * the reader marks secret files (`repo/queries/secret-marks.ts`) without
 * knowing who asks, and every answer that lists or shows a file goes through
 * here, so no handler can forget it. Looked for by shape: an object whose
 * `secret` is `{ mode, readable, purged }`.
 */
import { Predicate } from "effect";

type Info = { mode: string; readable: boolean; purged: boolean };

const isInfo = (value: unknown): value is Info =>
  Predicate.isObject(value) &&
  (value as Info).mode !== undefined &&
  typeof (value as Info).readable === "boolean" &&
  typeof (value as Info).purged === "boolean";

/** Every secret marker in `value`, at most `limit` deep. */
export function secretMarkers(value: unknown, found: Info[] = [], depth = 0): Info[] {
  if (depth > 12 || !Predicate.isObject(value)) return found;
  if (Array.isArray(value)) {
    for (const item of value) secretMarkers(item, found, depth + 1);
    return found;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "secret" && isInfo(child)) found.push(child);
    // Hunks and lines never hold a marker; skipping them keeps a big diff cheap.
    else if (key !== "lines" && key !== "hunks") secretMarkers(child, found, depth + 1);
  }
  return found;
}

/** Sets `readable` on every marker: the caller reads, and the version is not purged. */
export async function fillSecretReadable(
  value: unknown,
  canRead: () => Promise<boolean>,
): Promise<void> {
  const markers = secretMarkers(value);
  if (markers.length === 0) return;
  const reads = await canRead();
  for (const marker of markers) marker.readable = reads && !marker.purged;
}
