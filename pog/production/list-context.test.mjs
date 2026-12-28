import { expect, test } from "bun:test";
import { listContext } from "../apps/api/adapters/list-context.ts";

test("partial inventory reports stay with the correct account and list", async () => {
  const context = listContext();
  const start = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const first = [[], []];
  const second = [[], []];
  await Promise.all([
    context.run(...first, async () => {
      await start.promise;
      expect(context.unread("one region")).toBe(true);
      context.incomplete("bad page");
      finish.resolve();
    }),
    context.run(...second, async () => {
      start.resolve();
      await finish.promise;
      context.incomplete("bad count");
    }),
  ]);
  expect(first).toEqual([["one region"], ["bad page"]]);
  expect(second).toEqual([[], ["bad count"]]);
  expect(context.unread("outside")).toBe(false);
});

test("a failed inner list restores the caller's context", async () => {
  const context = listContext();
  const missing = [];
  const errors = [];
  const result = await context.run(missing, [], async () => {
    await expect(
      context.run([], errors, async () => {
        context.incomplete("incomplete");
        throw new Error("unavailable");
      }),
    ).rejects.toThrow("unavailable");
    context.unread("parent");
    return 9;
  });
  expect(result).toBe(9);
  expect(missing).toEqual(["parent"]);
  expect(errors).toEqual(["incomplete"]);
});
