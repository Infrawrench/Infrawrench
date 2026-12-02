/**
 * What a linked GitHub repository's run compares threads and comments by,
 * and the attribution line the app adds to what it posts for somebody.
 */
import { describe, expect, it } from "vitest";
import {
  type ThreadFields,
  attributionOf,
  commentDigest,
  normalizeText,
  reasonFromGithub,
  threadDigest,
  withAttribution,
  withoutAttribution,
} from "../digest";

const thread: ThreadFields = {
  title: "The build fails on Windows",
  body: "Steps:\n\n1. Build\n2. See it fail",
  state: "open",
  stateReason: null,
  labels: ["bug", "Windows"],
};

describe("digests", () => {
  it("ignore line endings, trailing space and the title's surrounding space", async () => {
    const same = await threadDigest(thread);
    expect(
      await threadDigest({
        ...thread,
        title: `  ${thread.title} `,
        body: `${thread.body.replace(/\n/g, "\r\n")}  \r\n\n`,
      }),
    ).toBe(same);
    expect(await commentDigest("one\r\ntwo  \n")).toBe(await commentDigest("one\ntwo"));
    expect(normalizeText("a\r\nb \n\t")).toBe("a\nb");
  });

  it("ignore the labels' order, case and repeats", async () => {
    expect(await threadDigest({ ...thread, labels: ["windows", "BUG", "bug"] })).toBe(
      await threadDigest(thread),
    );
    expect(await threadDigest({ ...thread, labels: ["bug"] })).not.toBe(await threadDigest(thread));
  });

  it("differ on what a person would see as a change", async () => {
    const base = await threadDigest(thread);
    const changes: Partial<ThreadFields>[] = [
      { title: "Another title" },
      { body: `${thread.body}\n3. Again` },
      { state: "closed", stateReason: "completed" },
    ];
    for (const change of changes) {
      expect(await threadDigest({ ...thread, ...change })).not.toBe(base);
    }
    expect(await commentDigest("one")).not.toBe(await commentDigest("two"));
  });

  it("differ on why a thread was closed, and read no reason as completed", async () => {
    const completed = await threadDigest({ ...thread, state: "closed", stateReason: "completed" });
    const notPlanned = await threadDigest({
      ...thread,
      state: "closed",
      stateReason: "not_planned",
    });
    expect(notPlanned).not.toBe(completed);
    expect(await threadDigest({ ...thread, state: "closed", stateReason: null })).toBe(completed);
    // An open thread's reason does not count.
    expect(await threadDigest({ ...thread, stateReason: "not_planned" })).toBe(
      await threadDigest(thread),
    );
  });
});

describe("reasonFromGithub", () => {
  it("maps GitHub's reasons, a duplicate as not planned", () => {
    expect(reasonFromGithub("open", "completed")).toBeNull();
    expect(reasonFromGithub("closed", "completed")).toBe("completed");
    expect(reasonFromGithub("closed", null)).toBe("completed");
    expect(reasonFromGithub("closed", "reopened")).toBe("completed");
    expect(reasonFromGithub("closed", "not_planned")).toBe("not_planned");
    expect(reasonFromGithub("closed", "duplicate")).toBe("not_planned");
  });
});

describe("attribution", () => {
  const URL = "https://git.example.com/acme/app/issues/3";
  const HOST = "git.example.com";

  it("comes off again, giving the text back", () => {
    const text = "First line\n\n- a list\n- of things";
    const posted = withAttribution(text, "ada", URL, HOST);
    expect(posted.startsWith(text)).toBe(true);
    expect(posted).toContain("Written by ada on [git.example.com](");
    expect(withoutAttribution(posted)).toBe(text);
    expect(attributionOf(posted).startsWith("\n\n<!--")).toBe(true);
    // Kept when the text is edited from here: the edit plus the old line.
    expect(withoutAttribution(posted) + attributionOf(posted)).toBe(posted);
    const edited = `${text}\n\nAn edit` + attributionOf(posted);
    expect(withoutAttribution(edited)).toBe(`${text}\n\nAn edit`);
  });

  it("leaves text without one as it is", () => {
    expect(withoutAttribution("plain text  ")).toBe("plain text  ");
    expect(attributionOf("plain text")).toBe("");
  });

  it("normalizes what it posts, so the digest of the text is unchanged", async () => {
    const posted = withAttribution("line\r\nnext  \n", "ada", URL, HOST);
    expect(withoutAttribution(posted)).toBe("line\nnext");
    expect(await commentDigest(withoutAttribution(posted))).toBe(
      await commentDigest("line\r\nnext  \n"),
    );
  });

  it("names nobody else: odd characters are stripped and no @ mention is made", () => {
    for (const name of ["@octocat", "evil @someone", "a]b(c)d", "x<script>", "ünïcode", "@"]) {
      const line = attributionOf(withAttribution("text", name, URL, HOST));
      expect(line).not.toContain("@");
      const who = /Written by (.*) on \[/.exec(line)?.[1];
      expect(who).toMatch(/^[A-Za-z0-9-]*$/);
    }
    expect(attributionOf(withAttribution("text", "evil @someone", URL, HOST))).toContain(
      "Written by evilsomeone on",
    );
    expect(attributionOf(withAttribution("text", null, URL, HOST))).toContain("Written by Someone");
  });
});
