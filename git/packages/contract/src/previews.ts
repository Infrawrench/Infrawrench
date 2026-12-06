/**
 * Previews: what a change looks like, at the top of its branch page. An
 * agent (or a person) records a trace entry of kind `preview` whose `media`
 * is what to show, in order: uploaded images and videos (`uploads.ts`) and
 * HTML documents. The page draws them as a carousel, each with the alt text
 * its writer gave.
 *
 * An HTML document is sent in the entry (`TraceMediaCreate.html`), kept by
 * the forge and served from `htmlPreviewPath` into a sandboxed frame on the
 * branch page and nowhere else. It has to stand on its own: it is given an
 * origin of its own and no network, so its styles, scripts and images are
 * inline (`data:` addresses for images and fonts). Scripts do not run until
 * the reader asks for them ({@link htmlPreviewSrc}), so a document should
 * look right without any. It is drawn with the site's theme in front of it
 * (`preview-theme.ts`), under the variable names T3 Code gives a page, so
 * one written for T3 Code's own HTML tools can be recorded as it is.
 */
import { UPLOAD_TYPES, uploadTypeOfExtension } from "./uploads";
import { parseHtmlPreviewPath, parseUploadFilePath } from "./urls";

/** What a piece of a preview is shown as. */
export type PreviewMediaKind = "image" | "video" | "html";

export const PREVIEW_LIMITS = {
  /** The pieces one `preview` entry shows. */
  mediaPerEntry: 12,
  /** The pieces all of one call's entries show together. */
  mediaPerCall: 48,
  /** One piece's alt text, in characters. */
  altLength: 500,
  /** One piece's caption, in characters. */
  captionLength: 1000,
  /** One HTML document, in bytes. */
  htmlBytes: 1024 * 1024,
  /** The HTML documents of one call together, in bytes. */
  htmlBytesPerCall: 4 * 1024 * 1024,
} as const;

/** A file on the forge that a preview can show, from its path. */
export interface PreviewFile {
  readonly kind: PreviewMediaKind;
  readonly repositoryId: string;
  readonly name: string;
}

/**
 * The file a path names, when it is one a preview can show: an uploaded
 * image or video, or a stored HTML document. Null for every other path.
 */
export const previewFileOfPath = (pathname: string): PreviewFile | null => {
  const upload = parseUploadFilePath(pathname);
  if (upload !== null) {
    const type = uploadTypeOfExtension(upload.extension);
    return type === null
      ? null
      : { kind: UPLOAD_TYPES[type].kind, repositoryId: upload.repositoryId, name: upload.name };
  }
  const document = parseHtmlPreviewPath(pathname);
  return document === null
    ? null
    : { kind: "html", repositoryId: document.repositoryId, name: document.name };
};

/**
 * The path a preview's `url` names, as its writer gave it: a path on the
 * forge, or the same with one of `origins` in front (an upload's
 * `absoluteUrl`). Null for an address anywhere else: a preview never loads
 * from another site.
 */
export const previewPathOf = (url: string, origins: readonly string[]): string | null => {
  const trimmed = url.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed.split(/[?#]/, 1)[0]!;
  try {
    const parsed = new URL(trimmed);
    return origins.includes(parsed.origin) ? parsed.pathname : null;
  } catch {
    return null;
  }
};

/** What a `sandbox` attribute holds for a document shown still, and for one whose scripts run. */
export const HTML_PREVIEW_SANDBOX = { still: "", running: "allow-scripts" } as const;

/** The query a document is asked for with when its scripts are to run. */
export const HTML_PREVIEW_RUN_QUERY = "run=1";

/** Where a frame loads a document from: as it is, or with its scripts running. */
export const htmlPreviewSrc = (path: string, run: boolean): string =>
  run ? `${path}?${HTML_PREVIEW_RUN_QUERY}` : path;

const VISUAL_EXTENSIONS = new Set([
  // Components and templates.
  "tsx",
  "jsx",
  "vue",
  "svelte",
  "astro",
  "html",
  "htm",
  "mdx",
  "erb",
  "hbs",
  "ejs",
  "pug",
  "twig",
  "liquid",
  "njk",
  "cshtml",
  "razor",
  "xaml",
  "qml",
  "storyboard",
  "xib",
  // Styles.
  "css",
  "scss",
  "sass",
  "less",
  "styl",
  // Pictures the interface draws.
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "ico",
]);

/** A test, a snapshot or a fixture: it draws nothing a person sees. */
const NOT_SHOWN =
  /(^|\/)(__tests__|__snapshots__|__fixtures__|fixtures|testdata)\/|\.(test|spec)\.[a-z]+$/i;

/**
 * Whether a changed file is likely to change what a person sees: a
 * component, a template, a style or a picture, and not a test of one. A
 * guess from the name, used only to say that a preview would help; nothing
 * is allowed or refused by it.
 */
export const isVisualPath = (path: string): boolean => {
  if (NOT_SHOWN.test(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 && VISUAL_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
};

/**
 * What a reviewer's "Ask for a preview" sends the branch's agent as an
 * instruction, and what the MCP server's tools say when a change that shows
 * on screen has none.
 */
export const PREVIEW_REQUEST =
  "Show what this change looks like. Take screenshots of what it changed (the screen before and after when that helps, or a short recording of something that moves), and record them as a `preview` trace entry with alt text for each: the `add_preview` tool uploads and records in one call. When no picture can be taken, an HTML preview of the result works too. They show in a carousel at the top of this page.";
