import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Revoking an `iwk_` key by presenting it: which row it reaches, and that a
 * string that cannot be a key never reaches the database.
 */

import { fakePostgres } from "./helpers/fake-postgres";

const pg = fakePostgres();
vi.mock("../db/client", () => ({ db: pg.db }));

process.env["ENCRYPTION_MASTER_KEY"] ??= Buffer.alloc(32, 1).toString("base64");

const { revokeApiKeyByPossession } = await import("../api-keys/revoke-by-possession");
const { keyedHash, legacySha256Hex } = await import("../encryption");

const KEY = "iwk_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

beforeEach(() => {
  pg.reset();
});

describe("revokeApiKeyByPossession", () => {
  it("revokes the live row whose keyed or legacy hash the key is, in any organization", async () => {
    pg.queueRows([
      { id: "k1", organizationId: "org-9", userId: "user-9", name: "ci", prefix: "iwk_01234567" },
    ]);
    const now = new Date("2026-12-04T12:00:00Z");
    const revoked = await revokeApiKeyByPossession(KEY, now);
    expect(revoked).toEqual({
      id: "k1",
      organizationId: "org-9",
      userId: "user-9",
      name: "ci",
      prefix: "iwk_01234567",
    });

    expect(pg.queries).toHaveLength(1);
    const [update] = pg.queries;
    expect(update!.sql).toMatch(/^update "api_keys" set "revoked_at" = \$1 where/);
    expect(update!.sql).toContain('"api_keys"."hashed_key" in ($2, $3)');
    expect(update!.sql).toContain('"api_keys"."revoked_at" is null');
    // Neither the key itself nor an organization: only its two digests.
    expect(update!.params).not.toContain(KEY);
    expect(update!.params).toContain(await keyedHash(KEY, "api-key"));
    expect(update!.params).toContain(await legacySha256Hex(KEY));
  });

  it("answers null when no live row matched", async () => {
    pg.queueRows([]);
    expect(await revokeApiKeyByPossession(KEY)).toBeNull();
  });

  it("never queries for something that is not a key", async () => {
    expect(await revokeApiKeyByPossession("iwg_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG")).toBe(
      null,
    );
    expect(await revokeApiKeyByPossession("")).toBeNull();
    expect(await revokeApiKeyByPossession(`iwk_${"a".repeat(1024)}`)).toBeNull();
    expect(pg.queries).toHaveLength(0);
  });
});
