/**
 * The client half of a fetch over smart HTTP: what `git fetch-pack` does
 * against a remote's `git-upload-pack`. Two-way sync uses it to bring
 * another host's branches and tags into a repository here.
 *
 * As git makes them:
 *
 * 1. `GET <url>/info/refs?service=git-upload-pack`, asking for protocol v2.
 *    A remote that speaks it answers what it can do, and a second request
 *    (`command=ls-refs`) lists the branches and tags; one that does not
 *    answers the classic ref advertisement ({@link fetchUploadAdvertisement}).
 * 2. `POST <url>/git-upload-pack` with the wants, the haves and `done` in
 *    one request: no negotiation rounds, so the remote may send a little
 *    more than is needed, never less. It answers the pack inside side-band
 *    packets, which come out of {@link fetchPack} as the bare pack, streamed.
 *
 * This module knows the wire and nothing else. Which refs to want, what the
 * repository here has, where the pack goes, the remote's address and its
 * credential are the caller's: it is handed a `fetch`, follows no redirect,
 * and puts nothing of a request or an answer into an error but a status
 * code and what the remote said, tidied ({@link FetchPackError}).
 */
import {
  DELIM_PKT,
  FLUSH_PKT,
  GitError,
  type ByteSource,
  type ObjectId,
  PktLineReader,
  concatBytes,
  decodePktLines,
  decodeText,
  encodePktLine,
  isObjectId,
  isValidRefName,
  iterateBytes,
} from "@infrawrench/git-core";
import { DEFAULT_AGENT, lineOf, parseCapabilities } from "./common";
import { MAX_ADVERTISEMENT_BYTES, type SendPackRemote } from "./send-pack";

export type FetchPackErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "redirected"
  | "not-git"
  | "bad-answer"
  /** The remote said why it stopped (an `ERR` line or a side-band error); its words are in the message, tidied. */
  | "remote"
  | "http";

/** Why a fetch failed, in a form that is safe to store and show. */
export class FetchPackError extends Error {
  override readonly name = "FetchPackError";
  constructor(
    readonly kind: FetchPackErrorKind,
    message: string,
    /** The HTTP status, when the remote answered with one. */
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

/** What a remote's `git-upload-pack` says before a fetch. */
export interface UploadAdvertisement {
  /** 2 when the remote speaks protocol v2; 0 for the classic protocol (v1 included). */
  readonly version: 0 | 2;
  /**
   * The remote's branches and tags (`refs/heads/*`, `refs/tags/*`) by full
   * name, whichever the version. Anything else it has (`refs/pull/*`,
   * notes) is left out, and so is a name that is not a valid ref's.
   */
  readonly refs: ReadonlyMap<string, ObjectId>;
  /** For each annotated tag in `refs`, the object it points at. */
  readonly peeled: ReadonlyMap<string, ObjectId>;
  /**
   * What the remote can do: the classic capability words, or under v2 the
   * capability lines as sent (`fetch=shallow wait-for-done`).
   */
  readonly capabilities: ReadonlySet<string>;
  /** The branch the remote's HEAD names, when it said. */
  readonly head: string | null;
}

export interface FetchPackInput {
  /** The objects to fetch, usually ref values from the advertisement. At least one. */
  readonly wants: readonly ObjectId[];
  /**
   * Commits the repository here already has, best first: the remote leaves
   * out what they reach. Only the first {@link MAX_FETCH_HAVES} are sent.
   */
  readonly haves: readonly ObjectId[];
  readonly advertisement: UploadAdvertisement;
}

/** The most haves one fetch sends. With no negotiation rounds, more would only make the request larger. */
export const MAX_FETCH_HAVES = 256;
/** The most bytes the remote may send before its pack starts (acknowledgments, shallow and wanted-ref lines). */
export const MAX_FETCH_PREAMBLE_BYTES = 8 * 1024 * 1024;
/** What the remote says about why it stopped is cut to this. */
const MAX_REASON = 200;

const ADVERTISEMENT_TYPE = "application/x-git-upload-pack-advertisement";
const RESULT_TYPE = "application/x-git-upload-pack-result";
const REQUEST_TYPE = "application/x-git-upload-pack-request";

/** Printable ASCII of bounded length: what a remote says is shown to a person and stored. */
const tidy = (text: string): string =>
  text
    .replace(/[^ -~]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, MAX_REASON)
    .trim();

const stopped = (said: string): FetchPackError => {
  const text = tidy(said);
  return new FetchPackError(
    "remote",
    text === ""
      ? "The remote stopped the fetch without saying why"
      : `The remote stopped the fetch: ${text}`,
  );
};

const unreadable = (): FetchPackError =>
  new FetchPackError("bad-answer", "The remote's answer to the fetch could not be read");

const truncated = (): FetchPackError =>
  new FetchPackError("bad-answer", "The remote's answer ended before the pack did");

const noPack = (): FetchPackError =>
  new FetchPackError("bad-answer", "The remote did not send a pack");

/** Only SHA-1 repositories are kept here; a remote in another format is refused before anything is asked of it. */
function checkObjectFormat(capabilities: ReadonlySet<string>): void {
  for (const capability of capabilities) {
    if (capability.startsWith("object-format=") && capability !== "object-format=sha1") {
      throw new FetchPackError(
        "bad-answer",
        "The remote's repository does not use SHA-1 object ids, which a repository here needs",
      );
    }
  }
}

/** A branch or a tag, the only refs a fetch here carries. */
const carried = (name: string): boolean =>
  (name.startsWith("refs/heads/") || name.startsWith("refs/tags/")) && isValidRefName(name);

/** The packets of a buffer that holds only whole ones, or a `bad-answer`. */
function packetsOf(body: Uint8Array, what: string) {
  try {
    return decodePktLines(body);
  } catch {
    throw new FetchPackError("bad-answer", `The remote's ${what} could not be read`);
  }
}

/**
 * Reads the body of `GET info/refs?service=git-upload-pack`. It may start
 * with the `# service=` line and its flush (a v2 remote may leave them out),
 * then either `version 2` and the capability lines up to a flush, or the
 * classic advertisement: a ref a line, the first carrying the capabilities
 * after a NUL. Under v2 `refs` is empty: {@link fetchUploadAdvertisement}
 * fills it with `ls-refs`.
 */
export function parseUploadAdvertisement(body: Uint8Array): UploadAdvertisement {
  const packets = packetsOf(body, "list of refs");
  const notSmart = (): never => {
    throw new FetchPackError("bad-answer", "The remote's list of refs is not a smart HTTP answer");
  };
  let at = 0;
  const first = packets[0];
  if (first?.type === "data" && lineOf(first.data).startsWith("# service=")) {
    if (lineOf(first.data) !== "# service=git-upload-pack") notSmart();
    // Metadata lines may follow, up to the flush.
    at = 1;
    while (at < packets.length && packets[at]!.type === "data") at++;
    if (at >= packets.length) notSmart();
    at++;
  }
  const next = packets[at];
  if (next?.type === "data" && lineOf(next.data) === "version 2") {
    const capabilities = new Set<string>();
    for (at++; at < packets.length; at++) {
      const pkt = packets[at]!;
      if (pkt.type !== "data") break;
      capabilities.add(lineOf(pkt.data));
    }
    if (at >= packets.length) notSmart();
    checkObjectFormat(capabilities);
    return { version: 2, refs: new Map(), peeled: new Map(), capabilities, head: null };
  }

  const refs = new Map<string, ObjectId>();
  const peeled = new Map<string, ObjectId>();
  let capabilities = new Set<string>();
  let sawFirst = false;
  let ended = false;
  for (; at < packets.length; at++) {
    const pkt = packets[at]!;
    if (pkt.type !== "data") {
      ended = pkt.type === "flush";
      break;
    }
    let line = lineOf(pkt.data);
    if (line === "version 1") continue;
    if (line.startsWith("ERR ")) throw stopped(line.slice(4));
    const nul = line.indexOf("\0");
    if (nul >= 0) {
      if (!sawFirst) capabilities = parseCapabilities(line.slice(nul + 1));
      line = line.slice(0, nul);
    }
    sawFirst = true;
    const space = line.indexOf(" ");
    const oid = line.slice(0, space);
    const name = line.slice(space + 1);
    if (space !== 40 || !isObjectId(oid)) {
      throw new FetchPackError(
        "bad-answer",
        "The remote's list of refs could not be read: a line does not start with an object id",
      );
    }
    if (name.endsWith("^{}")) {
      const base = name.slice(0, -3);
      if (carried(base)) peeled.set(base, oid);
      continue;
    }
    if (carried(name)) refs.set(name, oid);
  }
  if (!ended) notSmart();
  checkObjectFormat(capabilities);
  let head: string | null = null;
  for (const capability of capabilities) {
    if (capability.startsWith("symref=HEAD:")) {
      const target = capability.slice("symref=HEAD:".length);
      if (isValidRefName(target)) head = target;
    }
  }
  return { version: 0, refs, peeled, capabilities, head };
}

/** The refs, peeled values and HEAD in the answer to `command=ls-refs`, up to its flush. */
export function parseLsRefsAnswer(body: Uint8Array): {
  readonly refs: ReadonlyMap<string, ObjectId>;
  readonly peeled: ReadonlyMap<string, ObjectId>;
  readonly head: string | null;
} {
  const refs = new Map<string, ObjectId>();
  const peeled = new Map<string, ObjectId>();
  let head: string | null = null;
  let ended = false;
  for (const pkt of packetsOf(body, "list of refs")) {
    if (pkt.type !== "data") {
      ended = pkt.type === "flush";
      break;
    }
    const line = lineOf(pkt.data);
    if (line.startsWith("ERR ")) throw stopped(line.slice(4));
    const [oid, name, ...attributes] = line.split(" ");
    if (oid === undefined || name === undefined || (oid !== "unborn" && !isObjectId(oid))) {
      throw new FetchPackError(
        "bad-answer",
        "The remote's list of refs could not be read: a line does not start with an object id",
      );
    }
    for (const attribute of attributes) {
      if (name === "HEAD" && attribute.startsWith("symref-target:")) {
        const target = attribute.slice("symref-target:".length);
        if (isValidRefName(target)) head = target;
      } else if (attribute.startsWith("peeled:") && carried(name)) {
        const value = attribute.slice("peeled:".length);
        if (isObjectId(value)) peeled.set(name, value);
      }
    }
    if (oid !== "unborn" && carried(name)) refs.set(name, oid);
  }
  if (!ended) throw new FetchPackError("bad-answer", "The remote's list of refs was cut short");
  return { refs, peeled, head };
}

/** The bytes of a fetch's request: wants, the first {@link MAX_FETCH_HAVES} haves, `done`. */
export function encodeFetchPackRequest(
  input: FetchPackInput,
  agent: string = DEFAULT_AGENT,
): Uint8Array {
  const wants = [...new Set(input.wants)];
  const haves = [...new Set(input.haves)].slice(0, MAX_FETCH_HAVES);
  // Both are the caller's own values, so a bad one is a bug here, not the remote's doing.
  if (wants.length === 0) throw new GitError("bad-object", "a fetch needs at least one want");
  if (!wants.every(isObjectId) || !haves.every(isObjectId)) {
    throw new GitError("bad-object", "a want or a have is not an object id");
  }
  const offered = input.advertisement.capabilities;
  const sendsAgent = [...offered].some((capability) => capability.startsWith("agent="));
  const parts: Uint8Array[] = [];
  if (input.advertisement.version === 2) {
    parts.push(encodePktLine("command=fetch\n"));
    if (sendsAgent) parts.push(encodePktLine(`agent=${agent}\n`));
    if (offered.has("object-format=sha1")) parts.push(encodePktLine("object-format=sha1\n"));
    parts.push(DELIM_PKT, encodePktLine("ofs-delta\n"), encodePktLine("no-progress\n"));
    for (const oid of wants) parts.push(encodePktLine(`want ${oid}\n`));
    for (const oid of haves) parts.push(encodePktLine(`have ${oid}\n`));
    parts.push(encodePktLine("done\n"), FLUSH_PKT);
    return concatBytes(parts);
  }
  const chosen: string[] = [];
  if (offered.has("side-band-64k")) chosen.push("side-band-64k");
  else if (offered.has("side-band")) chosen.push("side-band");
  else {
    throw new FetchPackError(
      "bad-answer",
      "The remote cannot send a pack beside its messages (side-band), which this client needs",
    );
  }
  if (offered.has("ofs-delta")) chosen.push("ofs-delta");
  if (offered.has("no-progress")) chosen.push("no-progress");
  if (offered.has("object-format=sha1")) chosen.push("object-format=sha1");
  if (sendsAgent) chosen.push(`agent=${agent}`);
  wants.forEach((oid, index) => {
    parts.push(encodePktLine(index === 0 ? `want ${oid} ${chosen.join(" ")}\n` : `want ${oid}\n`));
  });
  parts.push(FLUSH_PKT);
  for (const oid of haves) parts.push(encodePktLine(`have ${oid}\n`));
  // No flush before `done`: a stateless upload-pack ends the conversation at one.
  parts.push(encodePktLine("done\n"));
  return concatBytes(parts);
}

/**
 * The pack in the answer to a fetch, side-band removed, as the remote sends
 * it. First what comes before the pack is skipped: under v2 every section up
 * to `packfile` (with `done` sent there are no acknowledgments, but
 * `shallow-info` or `wanted-refs` may come), under v0 the `ACK` and `NAK`
 * lines. Then channel 1 is yielded, channel 2 (progress) dropped, and
 * channel 3 ends it with a {@link FetchPackError} of kind `remote`. A stream
 * that ends before the closing flush is a `bad-answer`. Pulls a packet only
 * when the consumer asks for more.
 */
export async function* demuxFetchResponse(
  body: ByteSource,
  version: 0 | 2,
): AsyncGenerator<Uint8Array, void, void> {
  const reader = new PktLineReader(body);
  try {
    yield* packOf(reader, version);
  } catch (error) {
    if (error instanceof FetchPackError) throw error;
    if (error instanceof GitError) throw unreadable();
    throw error;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function* packOf(
  reader: PktLineReader,
  version: 0 | 2,
): AsyncGenerator<Uint8Array, void, void> {
  let preamble = 0;
  const counted = (data: Uint8Array): string => {
    preamble += data.length;
    if (preamble > MAX_FETCH_PREAMBLE_BYTES) {
      throw new FetchPackError(
        "bad-answer",
        "The remote sent more than a fetch's answer holds before its pack",
      );
    }
    const line = lineOf(data);
    if (line.startsWith("ERR ")) throw stopped(line.slice(4));
    return line;
  };

  if (version === 2) {
    for (;;) {
      const pkt = await reader.read();
      if (pkt === null) throw truncated();
      if (pkt.type !== "data") throw noPack();
      if (counted(pkt.data) === "packfile") break;
      // A section this client does not use: its lines up to the delimiter
      // that starts the next. A flush instead means no pack follows, as after
      // acknowledgments that did not end in `ready`.
      for (;;) {
        const inner = await reader.read();
        if (inner === null) throw truncated();
        if (inner.type === "delim") break;
        if (inner.type !== "data") throw noPack();
        counted(inner.data);
      }
    }
  }

  let sent = false;
  for (;;) {
    const pkt = await reader.read();
    if (pkt === null) throw truncated();
    if (pkt.type === "flush") {
      if (!sent) throw noPack();
      return;
    }
    if (pkt.type !== "data" || pkt.data.length === 0) throw unreadable();
    const channel = pkt.data[0];
    if (channel === 1) {
      if (pkt.data.length > 1) {
        sent = true;
        yield pkt.data.subarray(1);
      }
    } else if (channel === 2) {
      // Progress: no-progress was asked for, and nobody would see it.
    } else if (channel === 3) {
      throw stopped(decodeText(pkt.data.subarray(1)));
    } else {
      // Not a side-band packet: an `ERR`, or under v0 the lines before the pack.
      const line = counted(pkt.data);
      const before =
        version === 0 &&
        !sent &&
        (line === "NAK" ||
          line.startsWith("ACK ") ||
          line.startsWith("shallow ") ||
          line.startsWith("unshallow "));
      if (!before) throw unreadable();
    }
  }
}

const endpoint = (base: string, path: string): string => `${base.replace(/\/+$/, "")}/${path}`;

const headersFor = (
  remote: SendPackRemote,
  extra: Record<string, string>,
): Record<string, string> => ({
  "user-agent": `git/${remote.agent ?? DEFAULT_AGENT}`,
  ...(remote.authorization !== null ? { authorization: remote.authorization } : {}),
  ...extra,
});

/** What a status that is not 200 means, in words that name neither the address nor the credential. */
const refusal = (status: number, doing: string): FetchPackError => {
  if (status === 401) {
    return new FetchPackError("unauthorized", "The remote refused the credential", status);
  }
  if (status === 403) {
    return new FetchPackError(
      "forbidden",
      "The remote does not let this credential read the repository",
      status,
    );
  }
  if (status === 404) {
    return new FetchPackError(
      "not-found",
      "The remote has no such repository, or the credential cannot see it",
      status,
    );
  }
  if (status >= 300 && status < 400) {
    return new FetchPackError(
      "redirected",
      "The remote answered with a redirect, which is not followed: use the address it redirects to",
      status,
    );
  }
  return new FetchPackError("http", `The remote answered ${status} while ${doing}`, status);
};

const mediaType = (response: Response): string =>
  (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();

const notGit = (status: number): FetchPackError =>
  new FetchPackError(
    "not-git",
    "The address does not answer as a Git repository over smart HTTP",
    status,
  );

/** A whole answer that is small by nature (a list of refs), failing past `limit` bytes. */
async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array> {
  if (body === null) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for await (const chunk of iterateBytes(body)) {
    seen += chunk.length;
    if (seen > limit) {
      throw new FetchPackError(
        "bad-answer",
        "The remote's list of refs is larger than this client reads",
      );
    }
    chunks.push(chunk);
  }
  return concatBytes(chunks);
}

/** A request to `git-upload-pack`, checked to be a Git answer. The body is the caller's to read. */
async function postUploadPack(
  remote: SendPackRemote,
  version: 0 | 2,
  body: Uint8Array,
  doing: string,
): Promise<ReadableStream<Uint8Array>> {
  const response = await remote.fetch(endpoint(remote.url, "git-upload-pack"), {
    method: "POST",
    redirect: "manual",
    headers: headersFor(remote, {
      "content-type": REQUEST_TYPE,
      accept: RESULT_TYPE,
      ...(version === 2 ? { "git-protocol": "version=2" } : {}),
    }),
    // A request's bytes, made here: never a shared buffer.
    body: body as Uint8Array<ArrayBuffer>,
    ...(remote.signal ? { signal: remote.signal } : {}),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw refusal(response.status, doing);
  }
  if (mediaType(response) !== RESULT_TYPE || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    throw notGit(response.status);
  }
  return response.body;
}

/**
 * Asks the remote for its branches and tags and what its upload-pack can
 * do, in protocol v2 when it offers it (then with a second request,
 * `ls-refs` with `peel`, `symrefs` and the prefixes `refs/heads/` and
 * `refs/tags/`), so `refs` is filled either way. Redirects are not followed.
 */
export async function fetchUploadAdvertisement(
  remote: SendPackRemote,
): Promise<UploadAdvertisement> {
  const response = await remote.fetch(endpoint(remote.url, "info/refs?service=git-upload-pack"), {
    method: "GET",
    redirect: "manual",
    headers: headersFor(remote, {
      accept: "*/*",
      pragma: "no-cache",
      "git-protocol": "version=2",
    }),
    ...(remote.signal ? { signal: remote.signal } : {}),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw refusal(response.status, "listing its refs");
  }
  if (mediaType(response) !== ADVERTISEMENT_TYPE) {
    await response.body?.cancel().catch(() => undefined);
    throw notGit(response.status);
  }
  const advertised = parseUploadAdvertisement(
    await readBounded(response.body, MAX_ADVERTISEMENT_BYTES),
  );
  if (advertised.version !== 2) return advertised;

  const offered = advertised.capabilities;
  const lsRefs = [...offered].find((line) => line === "ls-refs" || line.startsWith("ls-refs="));
  if (
    lsRefs === undefined ||
    ![...offered].some((line) => line === "fetch" || line.startsWith("fetch="))
  ) {
    throw new FetchPackError("bad-answer", "The remote speaks protocol v2 but offers no fetch");
  }
  const parts: Uint8Array[] = [encodePktLine("command=ls-refs\n")];
  if ([...offered].some((line) => line.startsWith("agent="))) {
    parts.push(encodePktLine(`agent=${remote.agent ?? DEFAULT_AGENT}\n`));
  }
  if (offered.has("object-format=sha1")) parts.push(encodePktLine("object-format=sha1\n"));
  parts.push(DELIM_PKT, encodePktLine("peel\n"), encodePktLine("symrefs\n"));
  // An empty repository's HEAD still names its branch when the remote can say so.
  if (lsRefs.slice("ls-refs=".length).split(" ").includes("unborn")) {
    parts.push(encodePktLine("unborn\n"));
  }
  for (const prefix of ["HEAD", "refs/heads/", "refs/tags/"]) {
    parts.push(encodePktLine(`ref-prefix ${prefix}\n`));
  }
  parts.push(FLUSH_PKT);
  const answer = await postUploadPack(remote, 2, concatBytes(parts), "listing its refs");
  const listed = parseLsRefsAnswer(await readBounded(answer, MAX_ADVERTISEMENT_BYTES));
  return { ...advertised, ...listed };
}

/**
 * One fetch, with `done` in the first request (no negotiation rounds).
 * Answers the bare pack, side-band removed, as a stream that reads the
 * remote's answer only as it is read and never holds the pack whole;
 * cancelling it cancels the answer. Settles once the pack has started, so a
 * refusal (a want the remote does not have, a status) rejects here; a
 * failure later errors the stream. The pack stands on its own (no thin
 * pack) and may hold more than `haves` leave out, never less.
 *
 * Empty `wants` throw a {@link GitError}: there is nothing to fetch, and
 * asking for nothing is a bug in the caller.
 */
export async function fetchPack(
  remote: SendPackRemote,
  input: FetchPackInput,
): Promise<ReadableStream<Uint8Array>> {
  const version = input.advertisement.version;
  const request = encodeFetchPackRequest(input, remote.agent);
  const body = await postUploadPack(remote, version, request, "sending a pack");
  const reader = body.getReader();
  const cancelBody = (): Promise<void> => reader.cancel().catch(() => undefined);
  async function* chunks(): AsyncGenerator<Uint8Array, void, void> {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (value.length > 0) yield value;
      }
    } finally {
      await cancelBody();
    }
  }
  const pack = demuxFetchResponse(chunks(), version);
  let first: IteratorResult<Uint8Array, void>;
  try {
    first = await pack.next();
  } catch (error) {
    await cancelBody();
    throw error;
  }
  // `demuxFetchResponse` never ends without a byte of pack, so this is only a guard.
  let pending: Uint8Array | null = first.done ? null : first.value;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (pending !== null) {
          controller.enqueue(pending);
          pending = null;
          return;
        }
        try {
          const next = await pack.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel() {
        // Straight to the answer: a read that is waiting on the remote ends now, not when it next sends.
        await cancelBody();
        await pack.return(undefined).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}
