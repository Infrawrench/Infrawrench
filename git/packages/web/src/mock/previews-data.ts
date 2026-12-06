/**
 * What the mock's `preview` trace entries show (contract `previews.ts`), at
 * the paths the forge would serve it from:
 *
 * - **Images** are files of the fixture repository itself (the network
 *   diagram, which `feature/vpc-peering` redraws), held in the browser like a
 *   mock upload (`uploads-data.ts`).
 * - **The video** is `fixtures/previews/network-diagram.webm`, those two
 *   drawings fading into each other, held the same way.
 * - **The HTML document** is a file in `fixtures/previews/`. A frame loads
 *   its document from the server, never from the page, so the dev server
 *   answers it (`vite.config.ts` `mockPreviews`).
 */
import {
  type PreviewMediaKind,
  type TraceMedia,
  type TraceMediaCreate,
  htmlPreviewPath,
  previewFileOfPath,
  previewPathOf,
  uploadFilePath,
} from "@infrawrench/git-contract";
// Inlined: as a file of its own it would be written into every build, the mock's code gone or not.
import recording from "./fixtures/previews/network-diagram.webm?inline";
import type { RepositoryRecord } from "./db";
import { type GitFixture, blobAt, rawDataUrl } from "./git";
import { seedMockUpload } from "./uploads-data";

const DIAGRAM = "docs/images/network.png";

/** The document in `fixtures/previews/`: `docs/peering.md` as it renders, with a script that picks a zone. */
const PEERING_PAGE = "5d0c1e7a9b2f4c68a1d3e5f709b8c6d4.html";

/** The diagram as a commit has it, as an upload to `repo`. Null where the commit has none. */
function diagramAt(
  fx: GitFixture,
  repo: RepositoryRecord,
  commitOid: string,
  name: string,
): string | null {
  try {
    const path = uploadFilePath(repo.id, name);
    seedMockUpload(path, rawDataUrl(blobAt(fx, commitOid, DIAGRAM).blob, DIAGRAM));
    return path;
  } catch {
    return null;
  }
}

/** `feature/vpc-peering`'s: the diagram before and after, the two fading, and the new page. */
export function peeringPreview(
  fx: GitFixture,
  repo: RepositoryRecord,
  before: string,
  after: string,
): TraceMedia[] {
  const was = diagramAt(fx, repo, before, `${"b1".repeat(16)}.png`);
  const now = diagramAt(fx, repo, after, `${"a1".repeat(16)}.png`);
  const moving = uploadFilePath(repo.id, `${"c1".repeat(16)}.webm`);
  seedMockUpload(moving, recording);
  return [
    ...(was === null
      ? []
      : [
          {
            kind: "image" as const,
            url: was,
            alt: "The network diagram as it was: one box on the top tier, three on the middle tier and two on the bottom",
            caption: "Before",
          },
        ]),
    ...(now === null
      ? []
      : [
          {
            kind: "image" as const,
            url: now,
            alt: "The network diagram redrawn: a second box on the top tier, beside the first",
            caption: "After",
          },
        ]),
    {
      kind: "video",
      url: moving,
      alt: "The network diagram fading from the old drawing to the new one",
      caption: null,
    },
    {
      kind: "html",
      url: htmlPreviewPath(repo.id, PEERING_PAGE),
      alt: "The peering page as it renders, with the routes staging gets for the shared peer",
      caption: "docs/peering.md",
    },
  ];
}

/** What the mock's agent shows when it is asked for a preview: the diagram as the branch has it. */
export function requestedPreview(
  fx: GitFixture,
  repo: RepositoryRecord,
  head: string,
): TraceMedia[] {
  const shown = diagramAt(fx, repo, head, `${"d1".repeat(16)}.png`);
  return shown === null
    ? []
    : [
        {
          kind: "image",
          url: shown,
          alt: "The network diagram as this branch has it",
          caption: null,
        },
      ];
}

/**
 * What a recorded entry's `media` is kept as. Loosely: an uploaded file by
 * its path, as the kind the path says, and a document as the one this mock
 * can serve, whatever was sent (the mock has nowhere to keep another).
 */
export function recordedMedia(
  repo: RepositoryRecord,
  media: ReadonlyArray<TraceMediaCreate>,
): TraceMedia[] {
  return media.flatMap((item): TraceMedia[] => {
    const path =
      item.url === undefined
        ? htmlPreviewPath(repo.id, PEERING_PAGE)
        : previewPathOf(item.url, [location.origin]);
    const kind: PreviewMediaKind | null =
      path === null ? null : (previewFileOfPath(path)?.kind ?? null);
    return path === null || kind === null
      ? []
      : [{ kind, url: path, alt: item.alt, caption: item.caption ?? null }];
  });
}

/** How many things a branch's `preview` entries show. */
export const previewCount = (
  entries: ReadonlyArray<{ readonly kind: string; readonly media: ReadonlyArray<unknown> }>,
): number =>
  entries.reduce((total, entry) => total + (entry.kind === "preview" ? entry.media.length : 0), 0);
