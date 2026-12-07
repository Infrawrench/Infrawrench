import { describe, expect, it } from "vitest";
import { type ThreadPeople, actionFor, reasonsFor } from "../recipients";

const people = (given: Partial<ThreadPeople> = {}): ThreadPeople => ({
  authorUserId: "author",
  assigneeUserIds: [],
  writerUserIds: [],
  ...given,
});

/** Each person's reasons as plain data, so a test reads as a table. */
const told = (...args: Parameters<typeof reasonsFor>) =>
  Object.fromEntries([...reasonsFor(...args)].map(([id, reason]) => [id, reason.kinds]));

describe("who a change tells", () => {
  it("tells everyone who takes part of a comment, and never who wrote it", () => {
    expect(
      told(people({ assigneeUserIds: ["assignee"], writerUserIds: ["writer", "actor"] }), {
        action: "commented",
        actorUserId: "actor",
      }),
    ).toEqual({ author: ["comment"], assignee: ["comment"], writer: ["comment"] });
  });

  it("tells nobody about a comment on their own thread that only they are in", () => {
    expect(told(people(), { action: "commented", actorUserId: "author" })).toEqual({});
  });

  it("lists every reason one person has, the named ones first", () => {
    const reasons = reasonsFor(people({ assigneeUserIds: ["author"] }), {
      action: "commented",
      actorUserId: "actor",
      mentionedUserIds: ["author", "stranger"],
    });
    expect(reasons.get("author")?.kinds).toEqual(["mention", "comment"]);
    expect(reasons.get("stranger")?.kinds).toEqual(["mention"]);
    // Named people come first, so a cap on how many are told keeps them.
    expect([...reasons.keys()]).toEqual(["author", "stranger"]);
  });

  it("tells only the author of an approval or a request for changes", () => {
    for (const action of ["approved", "changes_requested"] as const) {
      expect(
        told(people({ assigneeUserIds: ["assignee"], writerUserIds: ["writer"] }), {
          action,
          actorUserId: "reviewer",
        }),
      ).toEqual({ author: ["review"] });
    }
  });

  it("tells the author of a commenting review as a review, and the others as a comment", () => {
    expect(
      told(people({ assigneeUserIds: ["assignee"], writerUserIds: ["writer"] }), {
        action: "reviewed",
        actorUserId: "reviewer",
      }),
    ).toEqual({ author: ["review"], assignee: ["comment"], writer: ["comment"] });
  });

  it("tells the author and the assignees that it was closed, reopened or merged", () => {
    for (const action of ["closed", "reopened", "merged"] as const) {
      expect(
        told(people({ assigneeUserIds: ["assignee"], writerUserIds: ["writer"] }), {
          action,
          actorUserId: "maintainer",
        }),
      ).toEqual({ author: ["state"], assignee: ["state"] });
    }
    // Closing your own issue tells you nothing.
    expect(told(people(), { action: "closed", actorUserId: "author" })).toEqual({});
  });

  it("tells only the people a new thread names or is assigned to", () => {
    expect(
      told(people({ assigneeUserIds: ["assignee"] }), {
        action: "opened",
        actorUserId: "author",
        mentionedUserIds: ["named", "author"],
        assignedUserIds: ["assignee", "author"],
      }),
    ).toEqual({ named: ["mention"], assignee: ["assigned"] });
  });

  it("tells the newly assigned, not who was assigned before", () => {
    expect(
      told(people({ assigneeUserIds: ["before", "new"] }), {
        action: "assigned",
        actorUserId: "maintainer",
        assignedUserIds: ["new"],
      }),
    ).toEqual({ new: ["assigned"] });
  });

  it("tells a job's change to everyone it concerns", () => {
    expect(told(people(), { action: "closed", actorUserId: null })).toEqual({ author: ["state"] });
  });

  it("says who wrote in the thread themselves: the author and whoever commented", () => {
    const reasons = reasonsFor(
      people({ assigneeUserIds: ["assignee"], writerUserIds: ["writer"] }),
      {
        action: "commented",
        actorUserId: "actor",
        mentionedUserIds: ["named"],
      },
    );
    expect(reasons.get("author")?.wrote).toBe(true);
    expect(reasons.get("writer")?.wrote).toBe(true);
    // Being assigned or named is somebody else's doing.
    expect(reasons.get("assignee")?.wrote).toBe(false);
    expect(reasons.get("named")?.wrote).toBe(false);
  });

  it("skips a thread whose author is gone", () => {
    expect(told(people({ authorUserId: null }), { action: "merged", actorUserId: "m" })).toEqual(
      {},
    );
  });
});

describe("what the message says happened", () => {
  it("is the change, except for someone assigned as a thread is opened", () => {
    expect(actionFor({ action: "opened" }, "assigned")).toBe("assigned");
    expect(actionFor({ action: "opened" }, "mention")).toBe("opened");
    expect(actionFor({ action: "commented" }, "comment")).toBe("commented");
    expect(actionFor({ action: "merged" }, "state")).toBe("merged");
  });
});
