import { beforeEach, describe, expect, it, vi } from "vitest";
import { signGitUnsubscribeToken } from "@infrawrench/client-core";

const unsubscribed: string[] = [];
let failing = false;
vi.mock("@infrawrench/server-core/git/notifications", () => ({
  unsubscribeGitNotifications: async (userId: string) => {
    if (failing) throw new Error("the database is away");
    unsubscribed.push(userId);
    return true;
  },
}));

const { handleUnsubscribe } = await import("../unsubscribe");

const KEY = "k".repeat(40);
const env = { GIT_JOB_TOKEN_KEY: KEY };
const request = (query: string, method = "POST") =>
  new Request(`https://git.example.test/-/notifications/unsubscribe${query}`, { method });

describe("the unsubscribe link", () => {
  beforeEach(() => {
    unsubscribed.length = 0;
    failing = false;
  });

  it("turns off the mail of the person its token was signed for, on a POST", async () => {
    const token = await signGitUnsubscribeToken(KEY, "user_1");
    const response = await handleUnsubscribe(request(`?token=${encodeURIComponent(token)}`), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(unsubscribed).toEqual(["user_1"]);
  });

  it("changes nothing on a GET: a mail scanner following the link unsubscribes nobody", async () => {
    const token = await signGitUnsubscribeToken(KEY, "user_1");
    for (const method of ["GET", "HEAD"]) {
      const response = await handleUnsubscribe(request(`?token=${token}`, method), env);
      expect(response.status).toBe(303);
      // The settings page, and nothing of the token goes with it.
      expect(response.headers.get("location")).toBe("/settings/notifications");
    }
    expect(unsubscribed).toEqual([]);
  });

  it("answers a token that is not good exactly as one that is, and does nothing", async () => {
    const good = await signGitUnsubscribeToken(KEY, "user_1");
    const answer = async (token: string) => {
      const response = await handleUnsubscribe(request(`?token=${encodeURIComponent(token)}`), env);
      return [response.status, await response.text()];
    };
    const expected = await answer(good);
    unsubscribed.length = 0;
    const other = await signGitUnsubscribeToken("x".repeat(40), "user_2");
    for (const bad of [other, "junk", `${good}x`, "a.b"])
      expect(await answer(bad)).toEqual(expected);
    expect(unsubscribed).toEqual([]);
  });

  it("does nothing on a deployment with no key to check a token with", async () => {
    const token = await signGitUnsubscribeToken(KEY, "user_1");
    const response = await handleUnsubscribe(request(`?token=${token}`), { GIT_JOB_TOKEN_KEY: "" });
    expect(response.status).toBe(200);
    expect(unsubscribed).toEqual([]);
  });

  it("refuses a request with no token, and any other method", async () => {
    expect((await handleUnsubscribe(request(""), env)).status).toBe(400);
    const response = await handleUnsubscribe(request("?token=x", "DELETE"), env);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
  });

  it("says so when it could not be recorded, so the mail client can try again", async () => {
    failing = true;
    const token = await signGitUnsubscribeToken(KEY, "user_1");
    const response = await handleUnsubscribe(request(`?token=${token}`), env);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(token);
  });
});
