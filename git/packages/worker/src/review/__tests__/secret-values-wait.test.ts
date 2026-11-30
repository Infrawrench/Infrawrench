/**
 * A trace or a finding is masked with the values of the branch's secret
 * files, and listing them walks every directory of the commit. Recording
 * waited on that walk for minutes with no answer at all (#1527); now it
 * waits a while and then refuses with a reason, storing nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailable } from "@infrawrench/git-contract";
import type { RepoReader } from "../../repo/reader";
import {
  SECRET_VALUES_WAIT_MS,
  SecretValuesPending,
  secretValuesAt,
  valuesToMaskWith,
} from "../secret-values";

const SECRET = "a-database-password-value";

/** A reader whose listing answers when `listing` does, with one structured file. */
function readerWith(listing: Promise<unknown>): RepoReader {
  return {
    secretFiles: () => listing,
    revealSecrets: async () => [
      {
        path: "config/prod.yaml",
        mode: "structured",
        content: new TextEncoder().encode(`password: ${SECRET}\n`),
      },
    ],
  } as unknown as RepoReader;
}

const LISTED = Promise.resolve({
  files: [{ path: "config/prod.yaml", mode: "structured", purged: false }],
  truncated: false,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("secretValuesAt", () => {
  it("answers the values when the listing comes in time", async () => {
    await expect(secretValuesAt(readerWith(LISTED), "refs/heads/work")).resolves.toContain(SECRET);
  });

  it("gives up once the wait is over rather than holding the request", async () => {
    vi.useFakeTimers();
    const answer = secretValuesAt(readerWith(new Promise(() => undefined)), "refs/heads/work");
    const settled = expect(answer).rejects.toBeInstanceOf(SecretValuesPending);
    await vi.advanceTimersByTimeAsync(SECRET_VALUES_WAIT_MS);
    await settled;
  });
});

describe("valuesToMaskWith", () => {
  it("refuses with a 503 that says nothing was kept, never answers no values", async () => {
    vi.useFakeTimers();
    const answer = valuesToMaskWith(readerWith(new Promise(() => undefined)), "refs/heads/work");
    const settled = answer.then(
      () => expect.unreachable("a write masked with nothing"),
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(SECRET_VALUES_WAIT_MS);
    const error = await settled;
    expect(error).toBeInstanceOf(ServiceUnavailable);
    expect(error).toMatchObject({ code: "secret_files_pending" });
    expect((error as ServiceUnavailable).error).toContain("Nothing was kept");
  });

  it("masks with nothing for a branch the reader cannot list (one nobody has pushed)", async () => {
    const missing = Promise.reject(new Error("ref_not_found"));
    await expect(
      valuesToMaskWith(
        { secretFiles: () => missing } as unknown as RepoReader,
        "refs/heads/not-yet",
      ),
    ).resolves.toEqual([]);
  });
});
