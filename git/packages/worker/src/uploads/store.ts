/**
 * The bytes of uploaded images and videos (contract `uploads.ts`): taking a
 * request's body into the bucket, and giving a stored file back, a range of
 * it when asked (a browser asks for a video in ranges, and Safari plays none
 * that is not served that way).
 *
 * **Stored** at `repos/<repository id>/uploads/<name>` in `OBJECTS`, under
 * the repository's own prefix, so deleting the repository deletes them with
 * its packs (`repo/do/repository.ts` `destroy`). `name` is 32 random hex
 * digits and the extension of what the file is. Random rather than a hash
 * of the content: the hash is known only once the whole body has passed,
 * and the body goes to the bucket as it arrives, never held whole in a
 * 128 MB isolate.
 *
 * **What a file is** comes from its first bytes (contract `inspectUpload`),
 * read before anything is stored; the type the sender names is never read.
 * The body is exactly as long as its `Content-Length`, which must be within
 * the limit of what the file is: a body that runs past it or stops short of
 * it is refused and nothing is kept.
 *
 * Nothing in this file decides who may do either: `route.ts` does, before it
 * calls in here.
 */
import {
  UPLOAD_LIMITS,
  type UploadKind,
  type UploadType,
  UPLOAD_TYPES,
  inspectUpload,
  uploadFilePath,
  uploadLimit,
  uploadTypeOfExtension,
} from "@infrawrench/git-contract";

/** What this module needs of the bucket. `mount.ts` hands it `OBJECTS`. */
export interface UploadBucket {
  put(
    key: string,
    value: ReadableStream<Uint8Array>,
    options: {
      readonly httpMetadata: { readonly contentType: string };
      readonly customMetadata: Record<string, string>;
    },
  ): Promise<unknown>;
  head(key: string): Promise<{ readonly size: number } | null>;
  get(
    key: string,
    options?: { readonly range: { readonly offset: number; readonly length: number } },
  ): Promise<{ readonly size: number; readonly body: ReadableStream<Uint8Array> } | null>;
}

/** The policy a file goes back with: a document opened from it can do nothing. */
export const UPLOAD_CONTENT_SECURITY_POLICY = "default-src 'none'; sandbox";

export const uploadKey = (repositoryId: string, name: string): string =>
  `repos/${repositoryId}/uploads/${name}`;

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** A new file's name: 128 random bits and the extension of what it is. */
export const newUploadName = (type: UploadType): string =>
  `${hex(crypto.getRandomValues(new Uint8Array(16)))}.${UPLOAD_TYPES[type].extension}`;

/** Why a body was refused, as the answer says it. */
export type UploadRefusal =
  | { readonly status: 411; readonly problem: string }
  | { readonly status: 413; readonly problem: string }
  | { readonly status: 415; readonly problem: string }
  | { readonly status: 400; readonly problem: string };

export type StoredUpload =
  | {
      readonly ok: true;
      readonly path: string;
      readonly type: UploadType;
      readonly kind: UploadKind;
      readonly size: number;
    }
  | ({ readonly ok: false } & UploadRefusal);

const megabytes = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB`;

/** The sentence a file over its limit is refused with. */
export const tooLarge = (kind: UploadKind): string =>
  `${kind === "video" ? "A video" : "An image"} must be ${megabytes(uploadLimit(kind))} or smaller`;

const SHORT_OR_LONG =
  "The upload did not arrive whole: its body was not as long as its Content-Length";

/** The body's declared length, or null when it gave none that can be used. */
const declaredLength = (request: Request): number | null => {
  const header = request.headers.get("content-length");
  if (header === null || !/^\d{1,12}$/.test(header)) return null;
  const length = Number(header);
  return length > 0 ? length : null;
};

/**
 * The rest of a body after its first chunks, exactly `length` bytes in all:
 * one that runs past it errors at once, one that stops short errors at its
 * end, so the bucket never keeps either.
 */
const exactly = (
  first: readonly Uint8Array[],
  reader: ReadableStreamDefaultReader<Uint8Array>,
  length: number,
): ReadableStream<Uint8Array> => {
  let seen = first.reduce((total, chunk) => total + chunk.byteLength, 0);
  const pending = [...first];
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = pending.shift();
      if (next !== undefined) {
        controller.enqueue(next);
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        if (seen === length) controller.close();
        else controller.error(new Error("The body is shorter than its Content-Length"));
        return;
      }
      seen += value.byteLength;
      if (seen > length) {
        await reader.cancel().catch(() => undefined);
        controller.error(new Error("The body is longer than its Content-Length"));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
};

/**
 * `stream` as the bucket takes a stream: of a length it knows. The Workers
 * runtime's `FixedLengthStream` says it, and errors on a body of any other
 * length as well; elsewhere (the tests) the stream goes as it is, and
 * {@link exactly} still holds it to the length.
 */
const ofKnownLength = (
  stream: ReadableStream<Uint8Array>,
  length: number,
): ReadableStream<Uint8Array> => {
  const Fixed = (
    globalThis as {
      FixedLengthStream?: new (length: number) => {
        readable: ReadableStream<Uint8Array>;
        writable: WritableStream<Uint8Array>;
      };
    }
  ).FixedLengthStream;
  if (Fixed === undefined) return stream;
  const fixed = new Fixed(length);
  // The put reads the other end; a failure here fails it too.
  stream.pipeTo(fixed.writable).catch(() => undefined);
  return fixed.readable;
};

/**
 * Takes an uploaded file from the request's body into the bucket, under
 * `repositoryId`. `uploadedBy` is kept beside it, for finding who put a file
 * there; it is never served.
 */
export const storeUpload = async (
  bucket: UploadBucket,
  request: Request,
  repositoryId: string,
  uploadedBy: string,
): Promise<StoredUpload> => {
  const length = declaredLength(request);
  if (length === null || request.body === null) {
    await request.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      status: 411,
      problem: "Send the file as the body, with its Content-Length",
    };
  }
  if (length > UPLOAD_LIMITS.videoBytes) {
    await request.body.cancel().catch(() => undefined);
    return { ok: false, status: 413, problem: tooLarge("video") };
  }

  // Enough of the start to say what the file is.
  const reader = request.body.getReader();
  const first: Uint8Array[] = [];
  let read = 0;
  while (read < UPLOAD_LIMITS.headBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    first.push(value);
    read += value.byteLength;
  }
  const head = new Uint8Array(Math.min(read, UPLOAD_LIMITS.headBytes));
  let at = 0;
  for (const chunk of first) {
    if (at >= head.length) break;
    const part = chunk.subarray(0, head.length - at);
    head.set(part, at);
    at += part.byteLength;
  }
  if (read > length) {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 400, problem: SHORT_OR_LONG };
  }
  const inspected = inspectUpload(head);
  if (!inspected.ok) {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 415, problem: inspected.problem };
  }
  if (length > uploadLimit(inspected.kind)) {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 413, problem: tooLarge(inspected.kind) };
  }

  const name = newUploadName(inspected.type);
  try {
    await bucket.put(
      uploadKey(repositoryId, name),
      ofKnownLength(exactly(first, reader, length), length),
      {
        httpMetadata: { contentType: inspected.type },
        customMetadata: { uploadedBy },
      },
    );
  } catch {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 400, problem: SHORT_OR_LONG };
  }
  return {
    ok: true,
    path: uploadFilePath(repositoryId, name),
    type: inspected.type,
    kind: inspected.kind,
    size: length,
  };
};

/** A single `bytes=` range of a file of `size` bytes: null for none or one not understood, `unsatisfiable` past its end. */
export const parseRange = (
  header: string | null,
  size: number,
): { readonly offset: number; readonly length: number } | "unsatisfiable" | null => {
  if (header === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, from, to] = match;
  if (from === "" && to === "") return null;
  if (from === "") {
    // The last `to` bytes.
    const suffix = Number(to);
    if (suffix === 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const offset = Number(from);
  if (offset >= size) return "unsatisfiable";
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (end < offset) return null;
  return { offset, length: end - offset + 1 };
};

const plain = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(`${body}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
  });

/**
 * A stored file as the answer to `GET` or `HEAD`: the type its extension
 * says, `nosniff`, the sandboxing policy, loadable by this site's pages only,
 * and a range of it when one is asked for. Kept by the browser for good (the
 * name is never reused) but by no shared cache: who may read it depends on
 * who asks.
 */
export const serveStoredUpload = async (
  request: Request,
  bucket: UploadBucket,
  repositoryId: string,
  name: string,
): Promise<Response> => {
  const extension = name.slice(name.lastIndexOf(".") + 1);
  const type = uploadTypeOfExtension(extension);
  if (type === null) return plain(404, "Not Found");
  const key = uploadKey(repositoryId, name);
  const common = {
    "content-type": type,
    "cache-control": "private, max-age=31536000, immutable",
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    "content-security-policy": UPLOAD_CONTENT_SECURITY_POLICY,
    "cross-origin-resource-policy": "same-origin",
  };

  const asked = request.headers.get("range");
  if (asked === null || request.method === "HEAD") {
    const object = request.method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
    if (object === null) return plain(404, "Not Found");
    const headers = { ...common, "content-length": String(object.size) };
    if ("body" in object) return new Response(object.body as never, { status: 200, headers });
    return new Response(null, { status: 200, headers });
  }

  const found = await bucket.head(key);
  if (found === null) return plain(404, "Not Found");
  const range = parseRange(asked, found.size);
  if (range === "unsatisfiable") {
    return plain(416, "Range Not Satisfiable", { "content-range": `bytes */${found.size}` });
  }
  const object = await bucket.get(key, range === null ? undefined : { range });
  if (object === null) return plain(404, "Not Found");
  if (range === null) {
    return new Response(object.body as never, {
      status: 200,
      headers: { ...common, "content-length": String(found.size) },
    });
  }
  return new Response(object.body as never, {
    status: 206,
    headers: {
      ...common,
      "content-length": String(range.length),
      "content-range": `bytes ${range.offset}-${range.offset + range.length - 1}/${found.size}`,
    },
  });
};
