import { describe, expect, it, vi } from "vitest";

// The module imports the database client at load; what is under test is pure.
vi.mock("../../db/client.js", () => ({ db: {} }));

const { gitNotificationMessage, gitThreadUrl, gitUnsubscribeUrl } =
  await import("../notifications");
const { verifyGitUnsubscribeToken } = await import("@infrawrench/client-core");

const input = {
  to: "ada@example.test",
  kind: "comment",
  action: "commented",
  actor: "Ben Okafor",
  owner: "acme",
  repository: "api",
  number: 12,
  title: "Retries never\n  back off",
  isPullRequest: false,
  issueId: "issue-1",
  excerpt: "It loops.\nSee the log.",
  forgeUrl: "https://git.infrawrench.com",
  unsubscribeUrl: "https://git.infrawrench.com/-/notifications/unsubscribe?token=t",
} as const;

describe("a notification's message", () => {
  it("names the thread, quotes the comment, links the page and says why it came", () => {
    const message = gitNotificationMessage(input);
    expect(message.to).toBe("ada@example.test");
    expect(message.subject).toBe("[acme/api] Retries never back off (#12)");
    expect(message.text).toBe(
      [
        "Ben Okafor commented on acme/api#12: Retries never back off",
        "",
        "> It loops.",
        "> See the log.",
        "",
        "https://git.infrawrench.com/acme/api/issues/12",
        "",
        "-- ",
        "You are getting this because you take part in it: you opened it, are assigned to it or commented on it.",
        "Change which emails you get: https://git.infrawrench.com/settings/notifications",
      ].join("\n"),
    );
    expect(message.html).toContain("Open the issue");
    expect(message.html).toContain("https://git.infrawrench.com/settings/notifications");
  });

  it("keeps one subject and one thread id for every message about a thread", () => {
    const first = gitNotificationMessage(input);
    const later = gitNotificationMessage({
      ...input,
      kind: "state",
      action: "closed",
      excerpt: "",
    });
    expect(later.subject).toBe(first.subject);
    expect(later.headers?.["In-Reply-To"]).toBe("<thread-issue-1@git.infrawrench.com>");
    expect(later.headers?.References).toBe(first.headers?.References);
    // Nothing to quote: no empty quotation.
    expect(later.text).not.toContain(">");
    expect(later.html).not.toContain("<blockquote");
  });

  it("carries the one-click unsubscribe headers, and leaves them out without an address", () => {
    expect(gitNotificationMessage(input).headers).toMatchObject({
      "List-Unsubscribe": "<https://git.infrawrench.com/-/notifications/unsubscribe?token=t>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    const without = gitNotificationMessage({ ...input, unsubscribeUrl: null }).headers ?? {};
    expect(Object.keys(without).sort()).toEqual(["In-Reply-To", "References"]);
  });

  it("escapes what people wrote in the HTML part", () => {
    const message = gitNotificationMessage({
      ...input,
      actor: "<b>Ben</b>",
      title: "<script>alert(1)</script>",
      excerpt: '<img src=x onerror="alert(1)">',
    });
    expect(message.html).not.toContain("<script>");
    expect(message.html).not.toContain("<img");
    expect(message.html).not.toContain("<b>Ben</b>");
    expect(message.html).toContain("&lt;script&gt;");
  });

  it("words each change, and a mention as a mention", () => {
    const said = (kind: string, action: string, actor: string | null = "Ben") =>
      gitNotificationMessage({ ...input, kind, action, actor } as never).text.split(":")[0];
    expect(said("mention", "opened")).toBe("Ben mentioned you in acme/api#12");
    expect(said("mention", "commented")).toBe("Ben mentioned you in a comment on acme/api#12");
    expect(said("mention", "reviewed")).toBe("Ben mentioned you in a review of acme/api#12");
    expect(said("assigned", "assigned")).toBe("Ben assigned you to acme/api#12");
    expect(said("review", "approved")).toBe("Ben approved acme/api#12");
    expect(said("review", "changes_requested")).toBe("Ben requested changes on acme/api#12");
    expect(said("review", "reviewed")).toBe("Ben reviewed acme/api#12");
    expect(said("state", "closed")).toBe("Ben closed acme/api#12");
    expect(said("state", "reopened")).toBe("Ben reopened acme/api#12");
    expect(said("state", "merged")).toBe("Ben merged acme/api#12");
    // A job, or an account that is gone.
    expect(said("state", "closed", null)).toBe("Someone closed acme/api#12");
  });

  it("links a branch page by its number", () => {
    expect(gitThreadUrl({ ...input, isPullRequest: true })).toBe(
      "https://git.infrawrench.com/acme/api/pulls/12",
    );
    expect(gitNotificationMessage({ ...input, isPullRequest: true }).html).toContain(
      "Open the branch",
    );
  });
});

describe("a person's unsubscribe address", () => {
  it("is signed for them under the key the forge checks it with", async () => {
    const key = "k".repeat(40);
    vi.stubEnv("GIT_JOB_TOKEN_KEY", key);
    const url = new URL((await gitUnsubscribeUrl("user_1"))!);
    expect(url.pathname).toBe("/-/notifications/unsubscribe");
    expect(await verifyGitUnsubscribeToken(key, url.searchParams.get("token")!)).toBe("user_1");
    vi.unstubAllEnvs();
  });

  it("is left out on a deployment with no key", async () => {
    vi.stubEnv("GIT_JOB_TOKEN_KEY", "");
    expect(await gitUnsubscribeUrl("user_1")).toBeNull();
    vi.unstubAllEnvs();
  });
});
