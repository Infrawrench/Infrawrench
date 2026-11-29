/**
 * Images and videos attached to what people and agents write: an ask, an
 * issue, a comment, a review thread, a trace entry or a finding. The file is
 * uploaded to its repository (`uploadPath`, `POST /<owner>/<repo>/uploads`)
 * and the answer is the Markdown that shows it, which the writer puts in
 * their text. The Markdown renderer draws a video path as a player and every
 * other path as an image.
 *
 * What a file is comes from its first bytes ({@link inspectUpload}), never
 * from the type or the name its sender gives: it is stored and served as that
 * type, under a name ending in that type's extension. Anything else is
 * refused, an SVG and HTML above all (both are documents).
 */

/** What an upload is shown as. */
export type UploadKind = "image" | "video";

export const UPLOAD_TYPES = {
  "image/png": { extension: "png", kind: "image" },
  "image/jpeg": { extension: "jpg", kind: "image" },
  "image/gif": { extension: "gif", kind: "image" },
  "image/webp": { extension: "webp", kind: "image" },
  "image/avif": { extension: "avif", kind: "image" },
  "video/mp4": { extension: "mp4", kind: "video" },
  "video/webm": { extension: "webm", kind: "video" },
  "video/quicktime": { extension: "mov", kind: "video" },
} as const satisfies Record<string, { readonly extension: string; readonly kind: UploadKind }>;

export type UploadType = keyof typeof UPLOAD_TYPES;
export type UploadExtension = (typeof UPLOAD_TYPES)[UploadType]["extension"];

export const UPLOAD_LIMITS = {
  /** The largest image, in bytes. */
  imageBytes: 10 * 1024 * 1024,
  /**
   * The largest video, in bytes: a few minutes of screen recording. Under
   * the 100 MB a Worker accepts as a request body on every plan.
   */
  videoBytes: 90 * 1024 * 1024,
  /** How many leading bytes {@link inspectUpload} needs to decide. */
  headBytes: 64,
  /** The longest alt text kept from a file's name. */
  altLength: 100,
} as const;

/** The most a file of this kind may be. */
export const uploadLimit = (kind: UploadKind): number =>
  kind === "video" ? UPLOAD_LIMITS.videoBytes : UPLOAD_LIMITS.imageBytes;

/** What a file input offers. The Worker reads what a file is from its bytes all the same. */
export const UPLOAD_ACCEPT = Object.keys(UPLOAD_TYPES).join(",");

/** The sentence an upload of some other kind of file is refused with. */
export const UPLOAD_UNSUPPORTED =
  "Attach a PNG, JPEG, GIF, WebP or AVIF image, or an MP4, WebM or QuickTime video";

/** What the Worker answers an upload with. */
export interface UploadAnswer {
  /** The path the file is served at, on this site (`uploadFilePath`). */
  readonly url: string;
  /** The same, with the site's origin. */
  readonly absoluteUrl: string;
  /** What to put in the text to show it: `![alt](url)`. */
  readonly markdown: string;
  readonly kind: UploadKind;
  readonly type: UploadType;
  /** In bytes. */
  readonly size: number;
}

export type UploadInspection =
  | { readonly ok: true; readonly type: UploadType; readonly kind: UploadKind }
  | { readonly ok: false; readonly problem: string };

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  at + length > bytes.length ? "" : String.fromCharCode(...bytes.subarray(at, at + length));

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte);

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const EBML = [0x1a, 0x45, 0xdf, 0xa3];

/** ISO base media brands a browser plays as MP4. */
const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "M4VH",
  "M4VP",
  "dash",
  "mmp4",
  "MSNV",
]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

/** The brands of an ISO base media file's `ftyp` box: its major brand first, then the compatible ones in `head`. */
const brandsOf = (head: Uint8Array): readonly string[] => {
  const size = ((head[0]! << 24) | (head[1]! << 16) | (head[2]! << 8) | head[3]!) >>> 0;
  const end = Math.min(size, head.length);
  const brands = [ascii(head, 8, 4)];
  // Bytes 12 to 16 are the minor version; the compatible brands follow.
  for (let at = 16; at + 4 <= end; at += 4) brands.push(ascii(head, at, 4));
  return brands;
};

const typeOf = (type: UploadType): UploadInspection => ({
  ok: true,
  type,
  kind: UPLOAD_TYPES[type].kind,
});

/**
 * What a file is, from its first bytes ({@link UPLOAD_LIMITS} `headBytes` of
 * them are enough). Not a full parse: the type decides how it is served, and
 * it is served with `nosniff` and a sandboxing policy, so a file that starts
 * like a PNG and is something else is a broken image and nothing more.
 */
export function inspectUpload(head: Uint8Array): UploadInspection {
  if (startsWith(head, PNG)) return typeOf("image/png");
  if (startsWith(head, JPEG)) return typeOf("image/jpeg");
  const six = ascii(head, 0, 6);
  if (six === "GIF87a" || six === "GIF89a") return typeOf("image/gif");
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 4) === "WEBP") return typeOf("image/webp");
  if (head.length >= 12 && ascii(head, 4, 4) === "ftyp") {
    const brands = brandsOf(head);
    const major = brands[0]!;
    if (AVIF_BRANDS.has(major)) return typeOf("image/avif");
    if (major === "qt  ") return typeOf("video/quicktime");
    if (brands.some((brand) => MP4_BRANDS.has(brand))) return typeOf("video/mp4");
  }
  // WebM is Matroska whose DocType is `webm`, near the start of its EBML header.
  if (startsWith(head, EBML) && ascii(head, 0, head.length).includes("webm")) {
    return typeOf("video/webm");
  }
  return { ok: false, problem: UPLOAD_UNSUPPORTED };
}

/** The type a stored file's extension stands for, or null. */
export const uploadTypeOfExtension = (extension: string): UploadType | null => {
  for (const [type, { extension: own }] of Object.entries(UPLOAD_TYPES)) {
    if (own === extension) return type as UploadType;
  }
  return null;
};

/**
 * The alt text a file's name gives: its name without the extension, with the
 * characters that would end the Markdown early taken out. Empty when nothing
 * is left, and the caller says what the file is instead.
 */
export const uploadAltText = (fileName: string | null | undefined): string =>
  (fileName ?? "")
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .replace(/[[\]\\<>`*_|!]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, UPLOAD_LIMITS.altLength)
    .trim();

/** The Markdown that shows an uploaded file. */
export const uploadMarkdown = (path: string, kind: UploadKind, fileName?: string | null): string =>
  `![${uploadAltText(fileName) || (kind === "video" ? "Video" : "Image")}](${path})`;
