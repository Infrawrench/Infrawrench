/**
 * The pure part of the secret file views: what the API's base64 becomes,
 * and what a secret file's row in a diff says. No React and no requests.
 * The tokens of a skeleton are `secret-tokens.ts`.
 */
import type { DiffFileSummary, SecretFileInfo } from "@infrawrench/git-contract";

/** The bytes the API sent as base64, as the text a checkout would have. */
export function decodeSecretContent(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder("utf-8").decode(bytes);
}

export type SecretDiffState =
  /** A whole-file secret: its committed blob is a pointer, and the diff has no lines. */
  | "whole"
  /** A skeleton's lines, values drawn as chips. */
  | "skeleton"
  /** Nobody can read the version any more. */
  | "purged";

export function secretDiffState(secret: SecretFileInfo): SecretDiffState {
  if (secret.purged) return "purged";
  return secret.mode === "file" ? "whole" : "skeleton";
}

/** What a secret file's diff says where its lines would be, before anyone reveals it. */
export function secretDiffNotice(file: Pick<DiffFileSummary, "secret" | "status">): string | null {
  const secret = file.secret;
  if (secret === undefined || secret === null) return null;
  const state = secretDiffState(secret);
  if (state === "purged") return "Purged";
  if (state === "skeleton") return null;
  return file.status === "added"
    ? "Secret file added"
    : file.status === "deleted"
      ? "Secret file deleted"
      : "Secret file changed";
}

/**
 * Whether a diff's secret file can be revealed: the caller may read it, it is
 * not purged, and the diff has a base to compare with (a root commit's has none).
 */
export const canRevealDiff = (
  secret: SecretFileInfo | null | undefined,
  baseOid: string | null | undefined,
): boolean =>
  secret !== undefined &&
  secret !== null &&
  secret.readable &&
  !secret.purged &&
  baseOid !== null &&
  baseOid !== undefined;
