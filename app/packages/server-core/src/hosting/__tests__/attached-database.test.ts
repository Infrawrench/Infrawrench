/**
 * Attaching an existing database (`databases.ts` `attachedResource`): the
 * row records the resource's own id (`{accountId}:{resourceTypeId}:{externalId}`),
 * which the plugin client's `getResource` and `resolveOutput` take, whether
 * the picker sent that id or the provider's, and only for a live resource of
 * the account and type.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const state = vi.hoisted(() => ({
  rows: [] as { id: string }[],
  where: [] as unknown[],
}));

vi.mock("../../db/client.js", () => {
  const chain = {
    from: () => chain,
    where: (cond: unknown) => {
      state.where.push(cond);
      return chain;
    },
    limit: async () => state.rows,
  };
  return { db: { select: () => chain } };
});

const { attachedResource } = await import("../databases.js");

const ACCOUNT = "acct-1";
const TYPE = "neon_project";
const FULL_ID = `${ACCOUNT}:${TYPE}:proj-abc`;
const input = (resourceId: string | undefined) => ({
  pluginId: "neon",
  resourceTypeId: TYPE,
  ...(resourceId === undefined ? {} : { resourceId }),
});

beforeEach(() => {
  state.rows = [];
  state.where.length = 0;
});

describe("attaching an existing database", () => {
  it("records the resource's own id when the picker sends it", async () => {
    state.rows = [{ id: FULL_ID }];
    expect(await attachedResource("org-1", ACCOUNT, input(FULL_ID))).toBe(FULL_ID);
  });

  it("records the resource's own id when the picker sends the provider's", async () => {
    state.rows = [{ id: FULL_ID }];
    expect(await attachedResource("org-1", ACCOUNT, input("proj-abc"))).toBe(FULL_ID);
  });

  it("prefers the exact id over another resource whose external id matches it", async () => {
    state.rows = [{ id: `${ACCOUNT}:${TYPE}:${FULL_ID}` }, { id: FULL_ID }];
    expect(await attachedResource("org-1", ACCOUNT, input(FULL_ID))).toBe(FULL_ID);
  });

  it("refuses a resource the account does not have, or an ambiguous provider id", async () => {
    await expect(attachedResource("org-1", ACCOUNT, input("proj-zzz"))).rejects.toThrow(
      "That database is not one of this account's resources.",
    );
    state.rows = [{ id: "a" }, { id: "b" }];
    await expect(attachedResource("org-1", ACCOUNT, input("proj-abc"))).rejects.toThrow(
      "That database is not one of this account's resources.",
    );
  });

  it("asks for a pick when none was sent", async () => {
    await expect(attachedResource("org-1", ACCOUNT, input(undefined))).rejects.toThrow(
      "Pick the database to attach.",
    );
    await expect(attachedResource("org-1", ACCOUNT, input("  "))).rejects.toThrow(
      "Pick the database to attach.",
    );
    expect(state.where).toEqual([]);
  });

  it("looks only among the organization's live resources of that account, plugin and type", async () => {
    state.rows = [{ id: FULL_ID }];
    await attachedResource("org-1", ACCOUNT, input("proj-abc"));
    const query = new PgDialect().sqlToQuery(state.where[0] as SQL);
    expect(query.sql).toContain('"resources"."organization_id" = $1');
    expect(query.sql).toContain('"resources"."account_id" = $2');
    expect(query.sql).toContain('"resources"."plugin_id" = $3');
    expect(query.sql).toContain('"resources"."resource_type_id" = $4');
    expect(query.sql).toContain('"resources"."deleted_at" is null');
    expect(query.sql).toContain('("resources"."id" = $5 or "resources"."external_id" = $6)');
    expect(query.params).toEqual(["org-1", ACCOUNT, "neon", TYPE, "proj-abc", "proj-abc"]);
  });
});
