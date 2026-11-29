/**
 * Secret files on git.infrawrench.com: the formats a committed secret file
 * takes, shared by the CLI's Git filter and the forge.
 *
 * A repository marks a path secret with `filter=iwsecret` in
 * `.gitattributes`. The blob committed there never holds the plaintext:
 *
 * - **Whole-file mode** commits a pointer, exactly these two lines:
 *
 *   ```
 *   infrawrench-secret 1
 *   id <64 lowercase hex>
 *   ```
 *
 *   where the id is `HMAC-SHA256(repoKey, "file\0" || content)`. A blob is a
 *   pointer only if it matches that byte for byte.
 *
 * - **Structured mode** (`.yaml`, `.yml`, `.json`) commits the original byte
 *   for byte, except that every scalar value's source span is replaced by a
 *   double-quoted token, `"iwsecret:1:<64 hex>"`, valid in YAML and JSON
 *   alike. The id is `HMAC-SHA256(repoKey, "value\0" || jsonPointer || "\0"
 *   || rawSpan)`, and the stored value is the raw span itself (quotes and
 *   block-scalar indicators included), so a smudge gives back exactly what
 *   was cleaned. Keys and comments stay visible.
 *
 * Anything structured mode cannot hold exactly (a parse error, anchors and
 * aliases, tags, several documents, merge keys, a flow collection over more
 * than one line, invalid UTF-8, more than {@link SECRET_FILE_LIMITS}'s values)
 * falls back to whole-file mode: a value is never left visible. Empty values
 * (YAML's `key:` with nothing after it) are left as they are, since there is
 * nothing in them to hide and no token fits in an empty span.
 *
 * The ids are HMACs under a per-repository key, never plain hashes, so
 * nobody can check a guess offline. The key lives with the repository's
 * store on the forge and is handed to its secret readers' CLIs.
 *
 * Everything here is pure (WebCrypto and `TextEncoder` only): it runs in a
 * Worker, in a Durable Object, in Node and in a test alike.
 */

import {
  CST,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  Lexer,
  parseAllDocuments,
  Scalar,
} from "yaml";

/** The Git filter, diff and merge driver name, and the `.gitattributes` attribute. */
export const SECRET_FILTER = "iwsecret";

/** The first line of a whole-file pointer, newline included. */
export const SECRET_POINTER_HEADER = "infrawrench-secret 1\n";

/** What every structured token starts with, inside its quotes. */
export const SECRET_TOKEN_PREFIX = "iwsecret:1:";

/**
 * Bounds on what one secret file may hold. A file over `maxFileBytes` is
 * refused outright; a structured file with more than `maxValues` values is
 * stored whole instead. `maxBlobBytes` bounds what the forge parses when it
 * checks a pushed blob (a skeleton is a little longer than its plaintext).
 */
export const SECRET_FILE_LIMITS = {
  maxFileBytes: 1024 * 1024,
  maxValues: 10_000,
  maxBlobBytes: 4 * 1024 * 1024,
} as const;

/** How deep a JSON document may nest before it is stored whole. */
const MAX_JSON_DEPTH = 256;

export type SecretMode = "file" | "structured";
export type SecretObjectKind = "file" | "value";
export type StructuredSecretFormat = "yaml" | "json";

/**
 * One stored object: a whole file's contents or one value's raw span. A
 * value carries the JSON pointer its id was computed with, so whoever stores
 * it can compute the id again and refuse one that does not match.
 */
export interface SecretObject {
  id: string;
  kind: SecretObjectKind;
  content: Uint8Array;
  pointer?: string;
}

/** A scalar value of a structured file, as offsets into its decoded text. */
export interface SecretValueSpan {
  pointer: string;
  start: number;
  end: number;
  raw: string;
}

/** What a committed blob at a secret path is, read from its bytes alone. */
export type SecretBlob = { mode: "file"; ids: [string] } | { mode: "structured"; ids: string[] };

export interface CleanedSecretFile {
  mode: SecretMode;
  /** The blob to commit: a pointer or a skeleton. */
  blob: Uint8Array;
  /** What has to be stored for `blob` to smudge, once per id. */
  objects: SecretObject[];
}

export interface SmudgedSecretFile {
  content: Uint8Array;
  /** Ids the lookup did not have; their pointer or tokens are left in place. */
  missing: string[];
}

export class SecretFileError extends Error {
  readonly code: "too_large";
  constructor(code: "too_large", message: string) {
    super(message);
    this.name = "SecretFileError";
    this.code = code;
  }
}

const encoder = new TextEncoder();
// `ignoreBOM` keeps a byte order mark in the text, so decoding and encoding
// again gives back the same bytes.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const ID = /^[0-9a-f]{64}$/;
const TOKEN = /^"iwsecret:1:([0-9a-f]{64})"$/;
const POINTER_LENGTH = SECRET_POINTER_HEADER.length + "id ".length + 64 + 1;

/** The `.gitattributes` line that marks `glob` secret. */
export function secretAttributesLine(glob: string): string {
  return `${glob} filter=${SECRET_FILTER} diff=${SECRET_FILTER} merge=${SECRET_FILTER}`;
}

/** A new per-repository key: 32 random bytes. */
export function generateSecretKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** The HMAC key ids are computed under, from its 32 raw bytes. */
export async function importSecretKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.byteLength !== 32) throw new Error("A secret file key is 32 bytes.");
  return crypto.subtle.importKey(
    "raw",
    new Uint8Array(raw),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function hmacHex(key: CryptoKey, parts: Uint8Array[]): Promise<string> {
  let length = 0;
  for (const part of parts) length += part.byteLength;
  const message = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    message.set(part, at);
    at += part.byteLength;
  }
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  let hex = "";
  for (const byte of signature) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

const FILE_LABEL = encoder.encode("file\0");
const VALUE_LABEL = encoder.encode("value\0");
const NUL = new Uint8Array([0]);

/** The id of a whole file's contents. */
export function secretFileId(key: CryptoKey, content: Uint8Array): Promise<string> {
  return hmacHex(key, [FILE_LABEL, content]);
}

/** The id of one structured value: its JSON pointer and its raw span. */
export function secretValueId(key: CryptoKey, pointer: string, raw: string): Promise<string> {
  return hmacHex(key, [VALUE_LABEL, encoder.encode(pointer), NUL, encoder.encode(raw)]);
}

/** The id `object` should have under `key`, or null when it cannot have one. */
export function expectedSecretObjectId(
  key: CryptoKey,
  object: SecretObject,
): Promise<string> | null {
  if (object.kind === "file") return secretFileId(key, object.content);
  if (object.pointer === undefined) return null;
  const raw = decodeUtf8(object.content);
  if (raw === null) return null;
  return secretValueId(key, object.pointer, raw);
}

export function isSecretId(value: string): boolean {
  return ID.test(value);
}

/** The pointer committed for the file with this id. */
export function formatSecretPointer(id: string): string {
  if (!ID.test(id)) throw new Error("A secret id is 64 lowercase hex digits.");
  return `${SECRET_POINTER_HEADER}id ${id}\n`;
}

/** The id of a whole-file pointer, or null when `blob` is not exactly one. */
export function parseSecretPointer(blob: Uint8Array | string): string | null {
  const text =
    typeof blob === "string" ? blob : blob.byteLength === POINTER_LENGTH ? decodeUtf8(blob) : null;
  if (text === null || text.length !== POINTER_LENGTH) return null;
  if (!text.startsWith(SECRET_POINTER_HEADER)) return null;
  const rest = text.slice(SECRET_POINTER_HEADER.length);
  if (!rest.startsWith("id ") || !rest.endsWith("\n")) return null;
  const id = rest.slice(3, -1);
  return ID.test(id) ? id : null;
}

/** The token a structured value is committed as, quotes included. */
export function formatSecretToken(id: string): string {
  if (!ID.test(id)) throw new Error("A secret id is 64 lowercase hex digits.");
  return `"${SECRET_TOKEN_PREFIX}${id}"`;
}

/** The id inside a raw span that is exactly a token, or null. */
export function parseSecretToken(raw: string): string | null {
  return TOKEN.exec(raw)?.[1] ?? null;
}

/** Which structured format a path's extension selects, if any. */
export function structuredSecretFormat(path: string): StructuredSecretFormat | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name.endsWith(".yaml") || name.endsWith(".yml")) return "yaml";
  if (name.endsWith(".json")) return "json";
  return null;
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/** RFC 6901: `~` is `~0` and `/` is `~1`. */
function pointerSegment(key: string): string {
  return `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/**
 * Every scalar value of a structured document, in source order, or null when
 * the document cannot be held in structured mode and must be stored whole.
 */
export function scanStructuredSecret(
  format: StructuredSecretFormat,
  text: string,
): SecretValueSpan[] | null {
  const spans = format === "json" ? scanJson(text) : scanYaml(text);
  if (spans === null) return null;
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]!.start < spans[i - 1]!.end) return null;
  }
  return spans;
}

// JSON (RFC 8259), by hand: offsets are the point, and no JSON parser gives them.

function scanJson(text: string): SecretValueSpan[] | null {
  const spans: SecretValueSpan[] = [];
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const ws = (): void => {
    while (at < text.length) {
      const c = text.charCodeAt(at);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) at++;
      else break;
    }
  };

  const string = (): string | null => {
    if (text.charCodeAt(at) !== 0x22) return null;
    const start = at;
    at++;
    while (at < text.length) {
      const c = text.charCodeAt(at);
      if (c === 0x22) {
        at++;
        try {
          return JSON.parse(text.slice(start, at)) as string;
        } catch {
          return null;
        }
      }
      if (c < 0x20) return null;
      if (c === 0x5c) {
        const e = text[at + 1];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) return null;
          at += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) {
          at += 2;
        } else {
          return null;
        }
      } else {
        at++;
      }
    }
    return null;
  };

  const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

  const value = (pointer: string, depth: number): boolean => {
    if (depth > MAX_JSON_DEPTH) return false;
    ws();
    const c = text[at];
    if (c === "{") {
      at++;
      ws();
      if (text[at] === "}") {
        at++;
        return true;
      }
      for (;;) {
        ws();
        const key = string();
        if (key === null) return false;
        ws();
        if (text[at] !== ":") return false;
        at++;
        if (!value(pointer + pointerSegment(key), depth + 1)) return false;
        ws();
        if (text[at] === ",") {
          at++;
          continue;
        }
        if (text[at] === "}") {
          at++;
          return true;
        }
        return false;
      }
    }
    if (c === "[") {
      at++;
      ws();
      if (text[at] === "]") {
        at++;
        return true;
      }
      for (let index = 0; ; index++) {
        if (!value(`${pointer}/${index}`, depth + 1)) return false;
        ws();
        if (text[at] === ",") {
          at++;
          continue;
        }
        if (text[at] === "]") {
          at++;
          return true;
        }
        return false;
      }
    }
    const start = at;
    if (c === '"') {
      if (string() === null) return false;
    } else if (text.startsWith("true", at)) {
      at += 4;
    } else if (text.startsWith("false", at)) {
      at += 5;
    } else if (text.startsWith("null", at)) {
      at += 4;
    } else {
      NUMBER.lastIndex = at;
      const match = NUMBER.exec(text);
      if (!match || match[0].length === 0) return false;
      at += match[0].length;
    }
    spans.push({ pointer, start, end: at, raw: text.slice(start, at) });
    return true;
  };

  if (!value("", 0)) return null;
  ws();
  return at === text.length ? spans : null;
}

// YAML, through the `yaml` package's lexer (to refuse what structured mode
// does not hold) and its parsed nodes' source ranges (for the spans). The
// document is never serialised again: the skeleton is the source text with
// spans replaced.

const REFUSED_YAML_TOKENS = new Set([
  "anchor",
  "tag",
  "alias",
  "directive-line",
  "byte-order-mark",
]);

function scanYaml(text: string): SecretValueSpan[] | null {
  try {
    for (const token of new Lexer().lex(text)) {
      if (REFUSED_YAML_TOKENS.has(CST.tokenType(token) ?? "")) return null;
    }
    const docs = parseAllDocuments(text, {
      keepSourceTokens: true,
      uniqueKeys: true,
      merge: false,
    });
    // An empty stream (nothing but comments) is an array with no documents.
    if (docs.length === 0) return "errors" in docs && docs.errors.length > 0 ? null : [];
    if (docs.length !== 1) return null;
    const doc = docs[0]!;
    if (doc.errors.length > 0 || doc.warnings.length > 0) return null;
    const spans: SecretValueSpan[] = [];
    return walkYaml(doc.contents, "", text, spans, 0) ? spans : null;
  } catch {
    return null;
  }
}

function walkYaml(
  node: unknown,
  pointer: string,
  text: string,
  spans: SecretValueSpan[],
  depth: number,
): boolean {
  if (depth > MAX_JSON_DEPTH) return false;
  if (node === null || node === undefined) return true;
  if (isAlias(node)) return false;
  if (isMap(node) || isSeq(node)) {
    if (node.flow) {
      const range = node.range;
      if (!range || /[\r\n]/.test(text.slice(range[0], range[1]))) return false;
    }
    if (isSeq(node)) {
      return node.items.every((item, index) =>
        walkYaml(item, `${pointer}/${index}`, text, spans, depth + 1),
      );
    }
    for (const pair of node.items) {
      if (!isPair(pair) || !isScalar(pair.key) || !pair.key.range) return false;
      const keySource = text.slice(pair.key.range[0], pair.key.range[1]);
      if (keySource === "<<") return false;
      const key = typeof pair.key.value === "string" ? pair.key.value : keySource;
      if (!walkYaml(pair.value, pointer + pointerSegment(key), text, spans, depth + 1))
        return false;
    }
    return true;
  }
  if (isScalar(node)) {
    if (!node.range) return false;
    let [start, end] = node.range;
    if (node.type === Scalar.BLOCK_LITERAL || node.type === Scalar.BLOCK_FOLDED) {
      // A block scalar's range ends after its line breaks; they stay in the
      // skeleton so the token is followed by the next line as the value was.
      while (end > start && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
    }
    if (end === start) return true;
    spans.push({ pointer, start, end, raw: text.slice(start, end) });
    return true;
  }
  return false;
}

/**
 * What a committed blob at `path` is: a pointer, a valid skeleton (every
 * scalar value exactly a token), or null when it is neither, which at a path
 * marked secret means plaintext.
 */
export function inspectSecretBlob(path: string, blob: Uint8Array): SecretBlob | null {
  const id = parseSecretPointer(blob);
  if (id !== null) return { mode: "file", ids: [id] };
  const format = structuredSecretFormat(path);
  if (format === null || blob.byteLength > SECRET_FILE_LIMITS.maxBlobBytes) return null;
  const text = decodeUtf8(blob);
  if (text === null) return null;
  const spans = scanStructuredSecret(format, text);
  if (spans === null || spans.length > SECRET_FILE_LIMITS.maxValues) return null;
  const ids: string[] = [];
  for (const span of spans) {
    const tokenId = parseSecretToken(span.raw);
    if (tokenId === null) return null;
    ids.push(tokenId);
  }
  return { mode: "structured", ids };
}

/** Whether a blob at `path` is a pointer or a skeleton that refers to anything. */
export function isSecretBlob(path: string, blob: Uint8Array): boolean {
  return inspectSecretBlob(path, blob) !== null;
}

export interface CleanSecretOptions {
  /** `iwsecret=whole` in `.gitattributes`: store the file whole whatever its type. */
  whole?: boolean;
}

/**
 * The blob to commit for `content` at `path`, and the objects it refers to.
 * Content that is already a pointer comes back unchanged with nothing to
 * store, and so does a skeleton: a value that is already a token is kept,
 * which is what lets someone who cannot read a file add a key to it.
 */
export async function cleanSecretFile(
  key: CryptoKey,
  path: string,
  content: Uint8Array,
  options: CleanSecretOptions = {},
): Promise<CleanedSecretFile> {
  if (content.byteLength > SECRET_FILE_LIMITS.maxFileBytes) {
    throw new SecretFileError(
      "too_large",
      `A secret file is at most ${SECRET_FILE_LIMITS.maxFileBytes / 1024 / 1024} MiB.`,
    );
  }
  if (parseSecretPointer(content) !== null) return { mode: "file", blob: content, objects: [] };
  const format = options.whole ? null : structuredSecretFormat(path);
  if (format !== null) {
    const structured = await cleanStructured(key, format, content);
    if (structured !== null) return structured;
  }
  const id = await secretFileId(key, content);
  return {
    mode: "file",
    blob: encoder.encode(formatSecretPointer(id)),
    objects: [{ id, kind: "file", content: new Uint8Array(content) }],
  };
}

async function cleanStructured(
  key: CryptoKey,
  format: StructuredSecretFormat,
  content: Uint8Array,
): Promise<CleanedSecretFile | null> {
  const text = decodeUtf8(content);
  if (text === null) return null;
  const spans = scanStructuredSecret(format, text);
  if (spans === null || spans.length > SECRET_FILE_LIMITS.maxValues) return null;
  const objects = new Map<string, SecretObject>();
  const values = new Map<string, string>();
  let out = "";
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start);
    let id = parseSecretToken(span.raw);
    if (id === null) {
      id = await secretValueId(key, span.pointer, span.raw);
      values.set(id, span.raw);
      if (!objects.has(id)) {
        objects.set(id, {
          id,
          kind: "value",
          content: encoder.encode(span.raw),
          pointer: span.pointer,
        });
      }
    }
    out += formatSecretToken(id);
    at = span.end;
  }
  out += text.slice(at);
  // Check the skeleton before handing it out: it must scan to the same
  // pointers, every value a token, and smudge back to the input exactly.
  // Anything else is stored whole.
  const again = scanStructuredSecret(format, out);
  if (again === null || again.length !== spans.length) return null;
  let back = "";
  at = 0;
  for (let i = 0; i < again.length; i++) {
    const span = again[i]!;
    if (span.pointer !== spans[i]!.pointer) return null;
    const id = parseSecretToken(span.raw);
    if (id === null) return null;
    back += out.slice(at, span.start) + (values.get(id) ?? span.raw);
    at = span.end;
  }
  back += out.slice(at);
  if (back !== text) return null;
  return { mode: "structured", blob: encoder.encode(out), objects: [...objects.values()] };
}

/**
 * The working-tree contents for a committed blob, given what the caller may
 * read. Anything the lookup does not have stays a pointer or a token, and is
 * listed in `missing`; a blob that is not a secret blob comes back as it is.
 */
export function smudgeSecretFile(
  path: string,
  blob: Uint8Array,
  lookup: (id: string) => Uint8Array | undefined,
): SmudgedSecretFile {
  const pointerId = parseSecretPointer(blob);
  if (pointerId !== null) {
    const content = lookup(pointerId);
    return content === undefined
      ? { content: blob, missing: [pointerId] }
      : { content, missing: [] };
  }
  const format = structuredSecretFormat(path);
  const text = format === null ? null : decodeUtf8(blob);
  const spans = format === null || text === null ? null : scanStructuredSecret(format, text);
  if (text === null || spans === null) return { content: blob, missing: [] };
  const missing = new Set<string>();
  let out = "";
  let at = 0;
  let changed = false;
  for (const span of spans) {
    const id = parseSecretToken(span.raw);
    const value = id === null ? undefined : lookup(id);
    const raw = value === undefined ? null : decodeUtf8(value);
    if (id !== null && raw === null) missing.add(id);
    out += text.slice(at, span.start) + (raw ?? span.raw);
    if (raw !== null) changed = true;
    at = span.end;
  }
  out += text.slice(at);
  return { content: changed ? encoder.encode(out) : blob, missing: [...missing] };
}

/** Every id a committed blob at `path` refers to (none for plaintext). */
export function secretIdsOf(path: string, blob: Uint8Array): string[] {
  return inspectSecretBlob(path, blob)?.ids ?? [];
}
