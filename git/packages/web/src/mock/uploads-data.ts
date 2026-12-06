/**
 * Uploaded images and videos in the dev mock: checked as the Worker checks
 * them (contract `inspectUpload`, `uploadLimit`), kept in the browser as
 * object URLs, and shown at the path the Worker would serve them at.
 */
import {
  UPLOAD_LIMITS,
  type UploadAnswer,
  inspectUpload,
  uploadFilePath,
  uploadLimit,
  uploadMarkdown,
  UPLOAD_TYPES,
} from "@infrawrench/git-contract";
import type { RepoRef } from "../lib/paths";
import { findRepository } from "./db";

const files = new Map<string, string>();

/** The object URL a mock upload's path stands for, or null. */
export const mockUpload = (path: string): string | null => files.get(path) ?? null;

/** A file the mock starts with (a preview's, `previews-data.ts`): `url` is what its path stands for. */
export const seedMockUpload = (path: string, url: string): void => {
  files.set(path, url);
};

export async function storeMockUpload(repo: RepoRef, file: File): Promise<UploadAnswer> {
  const repository = findRepository(repo.owner, repo.repo);
  const head = new Uint8Array(await file.slice(0, UPLOAD_LIMITS.headBytes).arrayBuffer());
  const inspected = inspectUpload(head);
  if (!inspected.ok) throw new Error(inspected.problem);
  if (file.size > uploadLimit(inspected.kind)) {
    throw new Error(
      `${inspected.kind === "video" ? "A video" : "An image"} must be ${Math.round(
        uploadLimit(inspected.kind) / (1024 * 1024),
      )} MB or smaller`,
    );
  }
  const name = `${[...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}.${UPLOAD_TYPES[inspected.type].extension}`;
  const path = uploadFilePath(repository.id, name);
  files.set(path, URL.createObjectURL(file.slice(0, file.size, inspected.type)));
  return {
    url: path,
    absoluteUrl: `${location.origin}${path}`,
    markdown: uploadMarkdown(path, inspected.kind, file.name),
    kind: inspected.kind,
    type: inspected.type,
    size: file.size,
  };
}
