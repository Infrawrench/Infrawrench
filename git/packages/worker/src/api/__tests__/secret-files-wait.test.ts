/**
 * `secretFilesFields`: an answer that lists secret files beside something
 * else (starting work, a branch's state) waits for them a little, never
 * minutes. The branch page showed no agent while its state waited.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { secretFilesFields } from "../handlers/secrets";

const FILE = { path: "infra/terraform.tfstate", mode: "file" as const, readable: true };

afterEach(() => {
  vi.useRealTimers();
});

describe("secretFilesFields", () => {
  it("gives the files when the listing answers in time", async () => {
    await expect(secretFilesFields(Promise.resolve([FILE]))).resolves.toEqual({
      secretFiles: [FILE],
    });
  });

  it("says nothing when there are none", async () => {
    await expect(secretFilesFields(Promise.resolve([]))).resolves.toEqual({});
  });

  it("says the listing is under way once the wait is over", async () => {
    vi.useFakeTimers();
    const slow = new Promise<(typeof FILE)[]>(() => undefined);
    const answer = secretFilesFields(slow, 2500);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(answer).resolves.toEqual({ secretFilesPending: true });
  });

  it("passes a failed listing on", async () => {
    await expect(secretFilesFields(Promise.reject(new Error("refused")))).rejects.toThrow(
      "refused",
    );
  });
});
