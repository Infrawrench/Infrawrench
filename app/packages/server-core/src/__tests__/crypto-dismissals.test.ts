import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePostgres } from "./helpers/fake-postgres";

const pg = fakePostgres();
vi.mock("../db/client", () => ({ db: pg.db }));

const {
  dismissCryptoAsset,
  listCryptoDismissals,
  normalizeCryptoDismissalReason,
  restoreCryptoAsset,
} = await import("../crypto/dismissals");
const { CryptoInputError } = await import("../crypto/errors");

const KEY = `ca1_${"ab".repeat(20)}`;
const stored = {
  assetKey: KEY,
  reason: "Rotates in March",
  dismissedByName: "Ada",
  dismissedByEmail: "ada@example.com",
  dismissedAt: "2026-12-01 10:00:00.000",
};

beforeEach(() => pg.reset());

describe("crypto dismissals", () => {
  it("upserts on (organization, asset key) so dismissing twice is one row", async () => {
    pg.queueRows([]);
    pg.queueRows([stored]);
    const dismissal = await dismissCryptoAsset("org-1", {
      assetKey: `  ${KEY} `,
      reason: "  Rotates in March ",
      userId: "user-1",
    });
    const insert = pg.queries[0]!;
    expect(insert.sql).toContain('insert into "crypto_dismissals"');
    expect(insert.sql).toContain('on conflict ("organization_id","asset_key") do update');
    expect(insert.params).toContain(KEY);
    expect(insert.params).toContain("Rotates in March");
    expect(insert.params).toContain("user-1");
    expect(dismissal).toEqual({
      assetKey: KEY,
      reason: "Rotates in March",
      dismissedBy: "Ada",
      dismissedAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("refuses a key that is not an asset key before touching the database", async () => {
    for (const assetKey of ["", "resource-1", "ca1_short", `ca1_${"zz".repeat(20)}`]) {
      await expect(dismissCryptoAsset("org-1", { assetKey })).rejects.toBeInstanceOf(
        CryptoInputError,
      );
    }
    expect(pg.queries).toEqual([]);
  });

  it("stores an empty note as none and caps a long one", () => {
    expect(normalizeCryptoDismissalReason("   ")).toBeNull();
    expect(normalizeCryptoDismissalReason(null)).toBeNull();
    expect(normalizeCryptoDismissalReason("x".repeat(900))).toHaveLength(500);
  });

  it("names whoever dismissed, falling back to their email, then to nobody", async () => {
    pg.queueRows([
      stored,
      { ...stored, dismissedByName: null },
      { ...stored, dismissedByName: null, dismissedByEmail: null },
    ]);
    const list = await listCryptoDismissals("org-1");
    expect(list.map((d) => d.dismissedBy)).toEqual(["Ada", "ada@example.com", null]);
    expect(pg.lastQuery().params).toContain("org-1");
  });

  it("restores within the organization only, and says whether anything was removed", async () => {
    pg.queueRows([{ id: "d1" }]);
    expect(await restoreCryptoAsset("org-1", ` ${KEY}`)).toBe(true);
    const removal = pg.lastQuery();
    expect(removal.sql).toContain('delete from "crypto_dismissals"');
    expect(removal.params).toEqual(expect.arrayContaining(["org-1", KEY]));
    pg.queueRows([]);
    expect(await restoreCryptoAsset("org-1", KEY)).toBe(false);
  });
});
