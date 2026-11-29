import { UPLOAD_LIMITS } from "@infrawrench/git-contract";
import { describe, expect, test } from "vitest";
import { isUploadedVideo, precheckUpload, uploadedFilePath } from "../uploads";

const PATH = `/-/uploads/3f2c1a9e-0000-4000-8000-000000000001/${"ab".repeat(16)}`;

describe("precheckUpload", () => {
  test("takes images and videos within their limits", () => {
    expect(precheckUpload({ type: "image/png", size: 1000 })).toBeNull();
    expect(precheckUpload({ type: "video/mp4", size: UPLOAD_LIMITS.videoBytes })).toBeNull();
    // A file the browser could not type is left to the Worker.
    expect(precheckUpload({ type: "", size: UPLOAD_LIMITS.imageBytes + 1 })).toBeNull();
  });

  test("says at once what the Worker would refuse", () => {
    expect(precheckUpload({ type: "application/pdf", size: 10 })).toBe(
      "Attach an image or a video",
    );
    expect(precheckUpload({ type: "image/png", size: 0 })).toBe("The file is empty");
    expect(precheckUpload({ type: "image/png", size: UPLOAD_LIMITS.imageBytes + 1 })).toBe(
      "An image must be 10 MB or smaller",
    );
    expect(precheckUpload({ type: "video/webm", size: UPLOAD_LIMITS.videoBytes + 1 })).toBe(
      "A video must be 90 MB or smaller",
    );
  });
});

describe("uploadedFilePath", () => {
  test.each([
    [`${PATH}.png`, `${PATH}.png`],
    [`${PATH}.png?x=1#y`, `${PATH}.png`],
    [`https://git.infrawrench.com${PATH}.mp4`, `${PATH}.mp4`],
    [`${location.origin}${PATH}.gif`, `${PATH}.gif`],
    [`https://example.com${PATH}.png`, null],
    [`${PATH}.svg`, null],
    ["/acme/infra/raw/main/a.png", null],
    ["javascript:alert(1)", null],
  ])("%s", (url, expected) => {
    expect(uploadedFilePath(url)).toBe(expected);
  });

  test("a video is a player and an image is not", () => {
    expect(isUploadedVideo(`${PATH}.mov`)).toBe(true);
    expect(isUploadedVideo(`${PATH}.webp`)).toBe(false);
    expect(isUploadedVideo("https://example.com/a.mp4")).toBe(false);
  });
});
