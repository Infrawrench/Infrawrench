/**
 * The `secretMerger` the server's merges use (git-ops `mergeTrees`): how a
 * secret file both sides changed is merged, with this repository's store,
 * which is local to the merge because both run in its Durable Object.
 *
 * - **Skeletons** are merged as text first. Keys changed on different sides
 *   merge cleanly with no plaintext involved, which is why structured mode
 *   exists; the result is kept when every value in it is still a token.
 * - **Otherwise** (a pointer on either side, or tokens of one key changed on
 *   both), the three plaintexts are merged with git-ops' text merge. A clean
 *   result is cleaned again under the repository's key (a pointer stays a
 *   pointer, a skeleton a skeleton) and stored; a conflict, or something the
 *   store does not hold, is a `secret` conflict, named by its path and
 *   never its contents.
 *
 * A trial merge (mergeability, `landed`) passes `store: false`: the same
 * deterministic blob is computed and nothing is written. The person merging
 * need not be a reader, since they never see the result.
 */
import { isBinary, mergeText, type SecretMerger } from "@infrawrench/git-ops";
import { type SecretStore, secretFormats } from "./secrets";

const EMPTY = new Uint8Array(0);

export function secretMerger(
  store: SecretStore,
  options: { readonly store: boolean },
): SecretMerger {
  return {
    async merge({ path, base, ours, theirs }) {
      const formats = await secretFormats();
      const inspected = [base, ours, theirs].map((blob) =>
        blob === null ? null : formats.inspectSecretBlob(path, blob),
      );
      const [baseSecret, oursSecret, theirsSecret] = inspected;
      if (baseSecret == null && oursSecret == null && theirsSecret == null) return null;

      // Structured on every side: a merge of the skeletons, when it stays one.
      if (
        oursSecret?.mode === "structured" &&
        theirsSecret?.mode === "structured" &&
        (base === null || baseSecret?.mode === "structured")
      ) {
        const merged = mergeText(base ?? EMPTY, ours, theirs);
        const again = merged.conflicts === 0 ? formats.inspectSecretBlob(path, merged.data) : null;
        if (again?.mode === "structured") return { merged: merged.data };
      }

      // The plaintexts, merged as text.
      const ids = [...new Set(inspected.flatMap((each) => each?.ids ?? []))];
      const held = new Map<string, Uint8Array>();
      for (const lookup of await store.get(ids)) {
        if (lookup.state !== "stored") return { conflict: true };
        held.set(lookup.id, lookup.content);
      }
      const plain = (blob: Uint8Array | null): Uint8Array | null => {
        if (blob === null) return EMPTY;
        const smudged = formats.smudgeSecretFile(path, blob, (id) => held.get(id));
        return smudged.missing.length > 0 ? null : smudged.content;
      };
      const sides = [plain(base), plain(ours), plain(theirs)];
      if (sides.some((side) => side === null || isBinary(side))) return { conflict: true };
      const merged = mergeText(sides[0]!, sides[1]!, sides[2]!);
      if (merged.conflicts > 0) return { conflict: true };
      const cleaned = await formats.cleanSecretFile(await store.key(), path, merged.data, {
        whole: oursSecret?.mode === "file" || (oursSecret == null && theirsSecret?.mode === "file"),
      });
      if (options.store) {
        const result = await store.put(cleaned.objects, null);
        if (result.refused.length > 0) return { conflict: true };
        // The server commits this itself, with no push to mark it.
        store.markReached(cleaned.objects.map((object) => object.id));
      }
      return { merged: cleaned.blob };
    },
  };
}
