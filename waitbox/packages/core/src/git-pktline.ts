/**
 * Git Smart HTTP pkt-line parser and push-policy enforcement for Waitbox's
 * Git Credential Proxy (`proxy.waitbox.io/git/:bindingId.git`).
 */

export const ZERO_OID = "0000000000000000000000000000000000000000";

export type GitPermission = "read" | "write_branch" | "write";

export interface GitRefUpdate {
  readonly oldOid: string;
  readonly newOid: string;
  readonly refName: string;
}

const HEX_4 = /^[0-9a-fA-F]{4}$/;
const OID_RE = /^[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?$/;

/**
 * Parses the command section of a `git-receive-pack` request body up to the
 * first flush packet (`0000`), returning every `(oldOid, newOid, refName)`
 * tuple. Throws if the pkt-line framing is malformed.
 */
export function parseReceivePackRefUpdates(body: Uint8Array): GitRefUpdate[] {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const updates: GitRefUpdate[] = [];
  let offset = 0;

  while (offset + 4 <= body.length) {
    const lenHex = decoder.decode(body.subarray(offset, offset + 4));
    if (!HEX_4.test(lenHex)) {
      throw new Error(`Malformed pkt-line length prefix "${lenHex}" at offset ${offset}`);
    }
    const len = parseInt(lenHex, 16);
    if (len === 0) {
      // Flush packet ends the ref-update command list (packfile follows).
      break;
    }
    if (len < 4 || offset + len > body.length) {
      throw new Error(`Invalid pkt-line length ${len} at offset ${offset}`);
    }

    const payloadBytes = body.subarray(offset + 4, offset + len);
    offset += len;

    // First command line may carry NUL-separated capabilities (`<cmd>\0<caps>`).
    const nulIdx = payloadBytes.indexOf(0);
    const cmdBytes = nulIdx >= 0 ? payloadBytes.subarray(0, nulIdx) : payloadBytes;
    const line = decoder.decode(cmdBytes).replace(/\r?\n$/, "");
    if (!line) continue;

    const parts = line.split(" ");
    if (parts.length !== 3) {
      throw new Error(`Malformed receive-pack command line "${line}"`);
    }
    const [oldOid = "", newOid = "", refName = ""] = parts;
    if (!OID_RE.test(oldOid) || !OID_RE.test(newOid) || !refName.startsWith("refs/")) {
      throw new Error(`Invalid ref update "${line}"`);
    }
    updates.push({ oldOid, newOid, refName });
  }

  return updates;
}

export type GitPushPolicyResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string; readonly refName?: string };

/**
 * Enforces Waitbox's repository binding permission modes on `git-receive-pack`:
 * - `read`: hard-rejects every push (403)
 * - `write_branch`: allows creating/updating branches strictly under
 *   `allowedPushRefPrefix` (blocks deletes, tags, `refs/heads/main`, etc.)
 * - `write`: allows branch and tag updates (`refs/heads/*`, `refs/tags/*`)
 *   strictly within the bound repository
 */
export function validateGitPushPolicy(
  updates: ReadonlyArray<GitRefUpdate>,
  permissions: GitPermission,
  allowedPushRefPrefix?: string | null,
): GitPushPolicyResult {
  if (permissions === "read") {
    return { allowed: false, reason: "Repository binding is read-only" };
  }

  if (updates.length === 0) {
    return { allowed: false, reason: "No ref updates present in receive-pack request" };
  }

  for (const update of updates) {
    const isDelete = /^0+$/.test(update.newOid);
    if (permissions === "write_branch") {
      const prefix = allowedPushRefPrefix?.trim() || "refs/heads/agent/";
      if (!prefix.startsWith("refs/heads/")) {
        return {
          allowed: false,
          reason: `Invalid allowedPushRefPrefix "${prefix}" (must start with refs/heads/)`,
          refName: update.refName,
        };
      }
      if (isDelete) {
        return {
          allowed: false,
          reason: `Ref deletion is forbidden in write_branch mode (${update.refName})`,
          refName: update.refName,
        };
      }
      if (update.refName.startsWith("refs/tags/")) {
        return {
          allowed: false,
          reason: `Tag pushes are forbidden in write_branch mode (${update.refName})`,
          refName: update.refName,
        };
      }
      if (!update.refName.startsWith(prefix)) {
        return {
          allowed: false,
          reason: `Ref "${update.refName}" is outside allowed prefix "${prefix}"`,
          refName: update.refName,
        };
      }
    } else if (permissions === "write") {
      if (!update.refName.startsWith("refs/heads/") && !update.refName.startsWith("refs/tags/")) {
        return {
          allowed: false,
          reason: `Only refs/heads/* and refs/tags/* may be pushed (${update.refName})`,
          refName: update.refName,
        };
      }
    }
  }

  return { allowed: true };
}
