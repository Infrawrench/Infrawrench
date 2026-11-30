/**
 * `SecretMarks.ofMarked`, what `secretFiles` asks of every file in a tree:
 * an unmarked file costs no storage read. With one per file it took minutes
 * on a monorepo, and every branch page, trace and push waited on it.
 */
import { describe, expect, it } from "vitest";
import type { ObjectId } from "@infrawrench/git-core";
import { SecretMarks } from "../secret-marks";
import type { Session } from "../session";

const ROOT = "a".repeat(40) as ObjectId;
const ATTRIBUTES = "b".repeat(40) as ObjectId;
const FILE = { oid: "c".repeat(40) as ObjectId, mode: "100644" };

function fakeSession(attributes: string) {
  const sizes: string[] = [];
  const blobs: Record<string, Uint8Array> = {
    [ATTRIBUTES]: new TextEncoder().encode(attributes),
    [FILE.oid]: new TextEncoder().encode("not a pointer\n"),
  };
  const session = {
    cache: {
      entryAt: async (_tree: ObjectId, path: readonly string[]) =>
        path.length === 1 && path[0] === ".gitattributes"
          ? { mode: "100644", oid: ATTRIBUTES }
          : null,
      blob: async (oid: ObjectId) => blobs[oid] ?? new Uint8Array(),
    },
    objects: {
      size: async (oid: ObjectId) => {
        sizes.push(oid);
        return blobs[oid]?.length ?? null;
      },
    },
    cx: { repo: { secrets: { states: () => new Map() } } },
  } as unknown as Session;
  return { session, sizes };
}

describe("SecretMarks.ofMarked", () => {
  it("answers an unmarked file without reading its size", async () => {
    const { session, sizes } = fakeSession("infra/*.tfstate filter=iwsecret\n");
    const marks = new SecretMarks(session);
    for (let i = 0; i < 500; i++) {
      expect(await marks.ofMarked(ROOT, `src/file-${i}.ts`, FILE)).toBeNull();
    }
    expect(sizes).toEqual([]);
  });

  it("still inspects a marked file", async () => {
    const { session, sizes } = fakeSession("infra/*.tfstate filter=iwsecret\n");
    const marks = new SecretMarks(session);
    // Marked, but its blob is neither a pointer nor a skeleton: not a secret file.
    expect(await marks.ofMarked(ROOT, "infra/terraform.tfstate", FILE)).toBeNull();
    expect(sizes).toEqual([FILE.oid]);
  });
});
