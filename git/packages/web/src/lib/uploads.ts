/**
 * Attaching an image or a video to text: the file goes to its repository's
 * upload route (contract `uploadPath`, worker `uploads/route.ts`) as the
 * request's body, and the answer is the Markdown that shows it. The Worker
 * reads what the file is from its bytes; the checks here only save a person
 * the wait for a refusal they could have been told about at once.
 */
import {
  SITE_ORIGIN,
  UPLOAD_ACCEPT,
  UPLOAD_LIMITS,
  UPLOAD_TYPES,
  type UploadAnswer,
  parseUploadFilePath,
  uploadPath,
  uploadTypeOfExtension,
} from "@infrawrench/git-contract";

import type { RepoRef } from "./paths";

export { UPLOAD_ACCEPT };

/** Sends a file to a repository and answers what the Worker said. */
export type UploadTransport = (repo: RepoRef, file: File) => Promise<UploadAnswer>;

const errorOf = async (response: Response): Promise<string> => {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error !== "") return body.error;
  } catch {
    // Not JSON: the status says it.
  }
  if (response.status === 413) return "The file is too large";
  if (response.status === 429) return "Too many uploads at once. Wait a minute and try again";
  return `The upload failed (${response.status})`;
};

const overTheWire: UploadTransport = async (repo, file) => {
  const url = `${uploadPath(repo.owner, repo.repo)}?name=${encodeURIComponent(file.name)}`;
  const response = await fetch(url, {
    method: "POST",
    body: file,
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/octet-stream" },
  });
  if (!response.ok) throw new Error(await errorOf(response));
  return (await response.json()) as UploadAnswer;
};

let transport: UploadTransport = overTheWire;

/** The dev mock's hook, and nothing else's: keeps uploads in the browser. */
export function setUploadTransport(next: UploadTransport): void {
  transport = next;
}

/**
 * The sentence a file is refused with before it is sent, or null. Only its
 * size and the type the browser guessed are read; the Worker decides.
 */
export function precheckUpload(file: Pick<File, "size" | "type">): string | null {
  const video = file.type.startsWith("video/");
  const image = file.type.startsWith("image/");
  if (file.type !== "" && !video && !image) {
    return "Attach an image or a video";
  }
  if (file.size === 0) return "The file is empty";
  const limit = video ? UPLOAD_LIMITS.videoBytes : UPLOAD_LIMITS.imageBytes;
  // A file the browser could not type is held to the larger limit, and the Worker reads it.
  if (file.size > (file.type === "" ? UPLOAD_LIMITS.videoBytes : limit)) {
    return `${video ? "A video" : "An image"} must be ${Math.round(limit / (1024 * 1024))} MB or smaller`;
  }
  return null;
}

/** Uploads a file to a repository and answers the Markdown that shows it. */
export async function uploadToRepository(repo: RepoRef, file: File): Promise<UploadAnswer> {
  const problem = precheckUpload(file);
  if (problem !== null) throw new Error(problem);
  return transport(repo, file);
}

/** This site's origins: where the Worker serves uploads. */
const siteOrigins = (): readonly string[] => [
  SITE_ORIGIN,
  ...(typeof location === "undefined" ? [] : [location.origin]),
];

/**
 * The path on this site of an uploaded file a URL in Markdown names, or
 * null for any other URL. An upload's `absoluteUrl` counts too, since an
 * agent may write that: the page loads it from this origin, never through
 * the image proxy (which does not fetch this site).
 */
export function uploadedFilePath(url: string): string | null {
  let path = url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    try {
      const parsed = new URL(url);
      if (!siteOrigins().includes(parsed.origin)) return null;
      path = parsed.pathname;
    } catch {
      return null;
    }
  } else {
    path = url.split(/[?#]/, 1)[0]!;
  }
  return parseUploadFilePath(path) === null ? null : path;
}

/** Whether a URL in Markdown is an uploaded video, which is drawn as a player. */
export function isUploadedVideo(url: string): boolean {
  const path = uploadedFilePath(url);
  const parsed = path === null ? null : parseUploadFilePath(path);
  const type = parsed === null ? null : uploadTypeOfExtension(parsed.extension);
  return type !== null && UPLOAD_TYPES[type].kind === "video";
}
