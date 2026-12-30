import { describe, expect, it } from "vitest";
import { keepAlive, runInRequestScope } from "../runtime/request-scope";

describe("keepAlive", () => {
  it("hands the promise to the scope's waitUntil and returns it unchanged", async () => {
    const kept: Promise<unknown>[] = [];
    await runInRequestScope({ waitUntil: (p) => kept.push(p) }, async () => {
      const p = Promise.resolve("done");
      expect(keepAlive(p)).toBe(p);
    });
    expect(kept).toHaveLength(1);
  });

  it("is a no-op outside a scope", () => {
    const p = Promise.resolve(1);
    expect(keepAlive(p)).toBe(p);
  });
});

describe("the db proxy", () => {
  it("binds prototype methods but passes own properties through unchanged", async () => {
    const { db } = await import("../db/client");
    class FakeDb {
      // Like drizzle's `$client`: an own property that is itself a callable
      // object with methods hanging off it.
      $client = Object.assign(() => "query", { end: () => "ended" });
      whoAmI(this: unknown) {
        return this;
      }
    }
    const fake = new FakeDb();
    await runInRequestScope({ db: fake }, async () => {
      expect(db.$client).toBe(fake.$client);
      expect((db.$client as unknown as { end: () => string }).end()).toBe("ended");
      const whoAmI = (db as unknown as FakeDb).whoAmI;
      expect(whoAmI()).toBe(fake);
    });
  });
});
