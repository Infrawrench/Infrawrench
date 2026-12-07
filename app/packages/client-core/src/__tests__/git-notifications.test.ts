import { describe, expect, it } from "vitest";
import {
  DEFAULT_GIT_NOTIFICATION_SETTINGS,
  GIT_NOTIFICATION_EXCERPT_LENGTH,
  GIT_NOTIFICATION_KINDS,
  disabledGitNotificationKinds,
  gitMentionedUsernames,
  gitNotificationExcerpt,
  gitNotificationSettingsOf,
  signGitUnsubscribeToken,
  verifyGitUnsubscribeToken,
  wantedGitNotificationKind,
} from "../git-notifications";

const KEY = "k".repeat(40);

describe("notification settings", () => {
  it("is everything on for someone with no row", () => {
    expect(gitNotificationSettingsOf(null)).toEqual(DEFAULT_GIT_NOTIFICATION_SETTINGS);
    // A copy: changing one person's answer never changes the defaults.
    gitNotificationSettingsOf(null).kinds.mention = false;
    expect(DEFAULT_GIT_NOTIFICATION_SETTINGS.kinds.mention).toBe(true);
  });

  it("reads the kinds that are off, and ignores ones it does not know", () => {
    const settings = gitNotificationSettingsOf({
      emailEnabled: true,
      disabledKinds: ["comment", "retired-kind"],
    });
    expect(settings.kinds).toEqual({
      mention: true,
      assigned: true,
      review: true,
      state: true,
      comment: false,
    });
    expect(disabledGitNotificationKinds(settings)).toEqual(["comment"]);
  });

  it("picks the most specific reason a person has left on", () => {
    const all = gitNotificationSettingsOf(null);
    expect(wantedGitNotificationKind(all, ["comment", "mention"])).toBe("mention");
    const noMentions = gitNotificationSettingsOf({
      emailEnabled: true,
      disabledKinds: ["mention"],
    });
    expect(wantedGitNotificationKind(noMentions, ["comment", "mention"])).toBe("comment");
    expect(wantedGitNotificationKind(noMentions, ["mention"])).toBeNull();
    const off = gitNotificationSettingsOf({ emailEnabled: false, disabledKinds: [] });
    expect(wantedGitNotificationKind(off, GIT_NOTIFICATION_KINDS)).toBeNull();
    expect(wantedGitNotificationKind(all, [])).toBeNull();
  });
});

describe("mentions", () => {
  it("finds usernames, each once, lowercased", () => {
    expect(gitMentionedUsernames("@Ada and @ben, then @ada again")).toEqual(["ada", "ben"]);
  });

  it("keeps the characters a username can have and drops a sentence's full stop", () => {
    expect(gitMentionedUsernames("ask @ada.b or @c_d-e.")).toEqual(["ada.b", "c_d-e"]);
    expect(gitMentionedUsernames("(@ada)")).toEqual(["ada"]);
  });

  it("does not read an address or a scoped package as a mention", () => {
    expect(gitMentionedUsernames("mail ada@example.test")).toEqual([]);
    expect(gitMentionedUsernames("install pkg@latest and a.b@c")).toEqual([]);
    expect(gitMentionedUsernames("a lone @ and @-dash")).toEqual([]);
  });

  it("stops at the limit", () => {
    const text = Array.from({ length: 30 }, (_, i) => `@user${i}`).join(" ");
    expect(gitMentionedUsernames(text)).toHaveLength(20);
    expect(gitMentionedUsernames(text, 3)).toEqual(["user0", "user1", "user2"]);
  });
});

describe("excerpt", () => {
  it("leaves a short text alone and cuts a long one", () => {
    expect(gitNotificationExcerpt("  hello  ")).toBe("hello");
    const cut = gitNotificationExcerpt("a".repeat(GIT_NOTIFICATION_EXCERPT_LENGTH + 50));
    expect([...cut]).toHaveLength(GIT_NOTIFICATION_EXCERPT_LENGTH + 1);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("never cuts a character in half", () => {
    const cut = gitNotificationExcerpt("😀".repeat(GIT_NOTIFICATION_EXCERPT_LENGTH + 1));
    expect(cut).toBe(`${"😀".repeat(GIT_NOTIFICATION_EXCERPT_LENGTH)}…`);
  });
});

describe("unsubscribe token", () => {
  it("names the person it was signed for", async () => {
    const token = await signGitUnsubscribeToken(KEY, "user_01ABC");
    expect(await verifyGitUnsubscribeToken(KEY, token)).toBe("user_01ABC");
  });

  it("refuses another key, another person's signature and junk", async () => {
    const token = await signGitUnsubscribeToken(KEY, "user_1");
    expect(await verifyGitUnsubscribeToken("x".repeat(40), token)).toBeNull();
    const other = await signGitUnsubscribeToken(KEY, "user_2");
    const forged = `${other.split(".")[0]}.${token.split(".")[1]}`;
    expect(await verifyGitUnsubscribeToken(KEY, forged)).toBeNull();
    for (const junk of ["", ".", "a.b.c", "not a token", `${token}.x`, "a".repeat(600)]) {
      expect(await verifyGitUnsubscribeToken(KEY, junk)).toBeNull();
    }
  });

  it("does not sign or verify with a key too short to trust", async () => {
    await expect(signGitUnsubscribeToken("short", "user_1")).rejects.toThrow();
    const token = await signGitUnsubscribeToken(KEY, "user_1");
    expect(await verifyGitUnsubscribeToken("short", token)).toBeNull();
  });

  it("is not a job token: the label keeps the two uses of the key apart", async () => {
    const { signGitJobToken } = await import("../git-job-token");
    const job = await signGitJobToken(KEY, {
      repositoryId: "r1",
      access: "read",
      runId: "run",
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    });
    expect(await verifyGitUnsubscribeToken(KEY, job.slice(4))).toBeNull();
  });
});
