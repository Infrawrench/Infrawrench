/** Shapes for secret files' answers. */
import type { DiffHunk } from "@infrawrench/git-contract";
import type { DiffHunk as OpsHunk } from "@infrawrench/git-ops";

/** git-ops' hunk as the contract's, for a diff of two plaintexts. */
export const hunkShapeOf = (hunk: OpsHunk): DiffHunk => ({
  oldStart: hunk.oldStart,
  oldLines: hunk.oldLines,
  newStart: hunk.newStart,
  newLines: hunk.newLines,
  section: "",
  lines: hunk.lines.map((line) => ({
    type: line.kind,
    content: line.text,
    oldLine: line.oldNumber,
    newLine: line.newNumber,
    ...(line.noNewline ? { noNewlineAtEnd: true as const } : {}),
  })),
});
