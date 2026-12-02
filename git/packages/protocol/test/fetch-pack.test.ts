/**
 * The fetch client against a real Git host: bare repositories behind
 * `git http-backend`, in protocol v2 and, with the `Git-Protocol` header
 * dropped, the classic protocol. What comes back is indexed by the real
 * `git index-pack` and checked with `git fsck`, so what is under test is the
 * conversation and the demultiplexing, nothing else.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  DELIM_PKT,
  FLUSH_PKT,
  GitError,
  concatBytes,
  encodePktLine,
  encodePktLines,
  encodeSideBand,
} from "@infrawrench/git-core";
import {
  FetchPackError,
  MAX_FETCH_HAVES,
  type SendPackRemote,
  type UploadAdvertisement,
  demuxFetchResponse,
  encodeFetchPackRequest,
  fetchPack,
  fetchUploadAdvertisement,
  parseUploadAdvertisement,
} from "../src";
import { allObjects, cleanupTempDirs, describeGit, git, gitOut, tempDir } from "./helpers";
import { type HttpBackend, startHttpBackend } from "./http-backend";

const USER = "x-access-token";
const PASSWORD = "test-credential-not-a-real-one";
const AUTH = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`;

/** Feeds a pack stream to `git index-pack --stdin` in `cwd`; answers the pack's name. */
async function indexPack(cwd: string, pack: ReadableStream<Uint8Array>): Promise<string> {
  const child = spawn("git", ["index-pack", "--stdin"], {
    cwd,
    env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  child.stdin.on("error", () => {});
  const closed = new Promise<number>((resolve) => child.on("close", (code) => resolve(code ?? -1)));
  const reader = pack.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!child.stdin.write(value)) {
      await new Promise((resolve) => child.stdin.once("drain", resolve));
    }
  }
  child.stdin.end();
  const status = await closed;
  if (status !== 0) throw new Error(`index-pack exited ${status}: ${Buffer.concat(err)}`);
  return Buffer.concat(out)
    .toString("utf8")
    .trim()
    .replace(/^pack\t/, "");
}

/** How many objects a pack indexed into `cwd` holds. */
async function objectsIn(cwd: string, name: string): Promise<number> {
  const listing = await gitOut(["verify-pack", "-v", `objects/pack/pack-${name}.idx`], { cwd });
  return listing.split("\n").filter((line) => /^[0-9a-f]{40} /.test(line)).length;
}

/** Points `cwd`'s refs where the advertisement says, then checks every object is there and sound. */
async function adopt(cwd: string, advertisement: UploadAdvertisement): Promise<void> {
  for (const [name, oid] of advertisement.refs) await git(["update-ref", name, oid], { cwd });
  await git(["fsck", "--strict", "--full", "--no-dangling"], { cwd });
}

describeGit("fetch-pack against git http-backend", () => {
  let backend: HttpBackend;
  let root: string;
  let source: string;
  let remote: SendPackRemote;
  /** The same remote without the `Git-Protocol` header, so it answers in the classic protocol. */
  let classic: SendPackRemote;
  const oid = (rev: string) => gitOut(["rev-parse", rev], { cwd: source });

  beforeAll(async () => {
    root = tempDir("fetch-pack-root");
    source = join(root, "source.git");
    await git(["init", "-q", "--bare", "-b", "main", source]);
    const work = tempDir("fetch-pack-work");
    await git(["init", "-q", "-b", "main", work]);
    for (const name of ["one", "two", "three", "four"]) {
      writeFileSync(join(work, `${name}.txt`), `${name}\n`.repeat(200));
      await git(["add", "."], { cwd: work });
      await git(["commit", "-q", "-m", name], { cwd: work });
    }
    await git(["checkout", "-q", "-b", "feature", "HEAD~2"], { cwd: work });
    writeFileSync(join(work, "feature.txt"), "feature\n");
    await git(["add", "."], { cwd: work });
    await git(["commit", "-q", "-m", "feature"], { cwd: work });
    await git(["tag", "-a", "-m", "release", "v1", "main~1"], { cwd: work });
    await git(["tag", "light", "main~3"], { cwd: work });
    await git(["push", "-q", source, "main", "feature", "v1", "light"], { cwd: work });
    // A ref that is neither a branch nor a tag, which the advertisement leaves out.
    await git(["update-ref", "refs/pull/1/head", await oid("feature")], { cwd: source });
    backend = await startHttpBackend({ root, username: USER, password: PASSWORD });
    remote = {
      url: `${backend.origin}/source.git`,
      authorization: AUTH,
      fetch: (url, init) => fetch(url, init),
    };
    classic = {
      ...remote,
      fetch: (url, init) => {
        const headers = { ...(init.headers as Record<string, string>) };
        delete headers["git-protocol"];
        return fetch(url, { ...init, headers });
      },
    };
  });

  afterAll(async () => {
    await backend.close();
    cleanupTempDirs();
  });

  const expectedRefs = async (): Promise<Record<string, string>> =>
    Object.fromEntries(
      (
        await gitOut(
          ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags"],
          {
            cwd: source,
          },
        )
      )
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" ") as [string, string]),
    );

  for (const [label, version] of [
    ["v2", 2],
    ["v0", 0],
  ] as const) {
    it(`lists branches and tags (${label})`, async () => {
      const advertised = await fetchUploadAdvertisement(version === 2 ? remote : classic);
      expect(advertised.version).toBe(version);
      expect(Object.fromEntries(advertised.refs)).toEqual(await expectedRefs());
      expect([...advertised.peeled]).toEqual([["refs/tags/v1", await oid("main~1")]]);
      expect(advertised.head).toBe("refs/heads/main");
    });

    it(`fetches every branch and tag into an empty repository (${label})`, async () => {
      const using = version === 2 ? remote : classic;
      const advertised = await fetchUploadAdvertisement(using);
      const pack = await fetchPack(using, {
        wants: [...advertised.refs.values()],
        haves: [],
        advertisement: advertised,
      });
      const target = tempDir(`fetch-pack-full-${label}`);
      await git(["init", "-q", "--bare", target]);
      await indexPack(target, pack);
      await adopt(target, advertised);
      expect(await allObjects(target)).toBe(
        (
          await gitOut(["rev-list", "--objects", "--no-object-names", "--branches", "--tags"], {
            cwd: source,
          })
        )
          .split("\n")
          .sort()
          .join("\n"),
      );
      expect(
        await gitOut(["cat-file", "-t", advertised.refs.get("refs/tags/v1")!], { cwd: target }),
      ).toBe("tag");
    });

    it(`fetches only what the haves do not reach (${label})`, async () => {
      const using = version === 2 ? remote : classic;
      const advertised = await fetchUploadAdvertisement(using);
      const target = tempDir(`fetch-pack-incremental-${label}`);
      await git(["init", "-q", "--bare", target]);
      const older = await oid("main~1");
      await indexPack(
        target,
        await fetchPack(using, { wants: [older], haves: [], advertisement: advertised }),
      );
      await git(["update-ref", "refs/heads/main", older], { cwd: target });

      const main = advertised.refs.get("refs/heads/main")!;
      const name = await indexPack(
        target,
        await fetchPack(using, { wants: [main], haves: [older], advertisement: advertised }),
      );
      // One commit, its tree and its new blob: none of the shared history.
      expect(await objectsIn(target, name)).toBe(3);
      await git(["update-ref", "refs/heads/main", main], { cwd: target });
      await git(["fsck", "--strict", "--full", "--no-dangling"], { cwd: target });
    });

    it(`is refused a want the remote does not have (${label})`, async () => {
      const using = version === 2 ? remote : classic;
      const advertised = await fetchUploadAdvertisement(using);
      const missing = "1234567890abcdef1234567890abcdef12345678";
      const error = await fetchPack(using, {
        wants: [missing],
        haves: [],
        advertisement: advertised,
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(FetchPackError);
      expect((error as FetchPackError).kind).toBe("remote");
      expect((error as FetchPackError).message).toMatch(/^The remote stopped the fetch: /);
    });
  }

  it("sends the credential on every request", async () => {
    const before = backend.requests.length;
    const advertised = await fetchUploadAdvertisement(remote);
    const pack = await fetchPack(remote, {
      wants: [advertised.refs.get("refs/heads/feature")!],
      haves: [],
      advertisement: advertised,
    });
    await new Response(pack).arrayBuffer();
    // A request is logged when its git exits, which can be after the answer has been read.
    const made = () => backend.requests.slice(before);
    for (let tries = 0; made().filter((request) => request.method === "POST").length < 2; tries++) {
      expect(tries).toBeLessThan(200);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // info/refs, ls-refs and the fetch (and perhaps an earlier test's last request).
    expect(made().filter((request) => request.method === "GET")).toHaveLength(1);
    expect(made().every((request) => request.authorization === AUTH)).toBe(true);
  });

  it("says what went wrong without the address or the credential, and follows no redirect", async () => {
    const wrong = { ...remote, authorization: "Basic bm9wZTpub3Bl" };
    const unauthorized = await fetchUploadAdvertisement(wrong).catch((error: unknown) => error);
    expect(unauthorized).toBeInstanceOf(FetchPackError);
    expect((unauthorized as FetchPackError).kind).toBe("unauthorized");
    expect((unauthorized as FetchPackError).status).toBe(401);

    // Back to this host: a client that followed it would be redirected again and again.
    backend.behave({ redirect: `${backend.origin}/source.git/info/refs?service=git-upload-pack` });
    const redirects = () => backend.requests.filter((request) => request.status === 302).length;
    const before = redirects();
    const redirected = await fetchUploadAdvertisement(remote).catch((error: unknown) => error);
    const after = redirects();
    backend.behave({ redirect: null, status: 403 });
    const forbidden = await fetchUploadAdvertisement(remote).catch((error: unknown) => error);
    backend.behave({ status: 404 });
    const missing = await fetchUploadAdvertisement(remote).catch((error: unknown) => error);
    backend.behave({ status: null });
    expect((redirected as FetchPackError).kind).toBe("redirected");
    expect(after - before).toBe(1);
    expect((forbidden as FetchPackError).kind).toBe("forbidden");
    expect((forbidden as FetchPackError).message).toBe(
      "The remote does not let this credential read the repository",
    );
    expect((missing as FetchPackError).kind).toBe("not-found");
    for (const error of [unauthorized, redirected, forbidden, missing] as FetchPackError[]) {
      expect(error.message).not.toContain("127.0.0.1");
      expect(error.message).not.toContain(PASSWORD);
      expect(error.message).not.toContain("Basic");
    }

    const notGit = await fetchUploadAdvertisement({
      ...remote,
      fetch: async () =>
        new Response("<html></html>", { headers: { "content-type": "text/html" } }),
    }).catch((error: unknown) => error);
    expect((notGit as FetchPackError).kind).toBe("not-git");
  });
});

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const text = (value: string) => new TextEncoder().encode(value);

async function drain(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return concatBytes(chunks);
}

it("demultiplexes a classic answer, cut anywhere, and stops at a remote's error", async () => {
  const answer = concatBytes([
    encodePktLine(`ACK ${A}\n`),
    ...encodeSideBand(2, text("Counting objects\r")),
    ...encodeSideBand(1, text("PACK-one-")),
    ...encodeSideBand(1, text("two")),
    ...encodeSideBand(3, text("pack-objects died\u0007\n\u001b[31mbadly")),
  ]);
  // One byte at a time, so every packet arrives in pieces.
  const pieces = [...answer].map((byte) => new Uint8Array([byte]));
  const chunks: string[] = [];
  const error = await (async () => {
    for await (const chunk of demuxFetchResponse(pieces, 0))
      chunks.push(new TextDecoder().decode(chunk));
  })().catch((caught: unknown) => caught);
  expect(chunks.join("")).toBe("PACK-one-two");
  expect(error).toBeInstanceOf(FetchPackError);
  expect((error as FetchPackError).kind).toBe("remote");
  expect((error as FetchPackError).message).toBe(
    "The remote stopped the fetch: pack-objects died [31mbadly",
  );
});

it("cuts a remote's error to 200 printable characters", async () => {
  const long = "x".repeat(500);
  const error = await drain(
    demuxFetchResponse(
      [concatBytes([encodePktLine("NAK\n"), ...encodeSideBand(3, text(long))])],
      0,
    ),
  ).catch((caught: unknown) => caught);
  expect((error as FetchPackError).message).toBe(
    `The remote stopped the fetch: ${"x".repeat(200)}`,
  );
});

it("skips v2 sections before the packfile and ends at the flush", async () => {
  const answer = concatBytes([
    encodePktLine("shallow-info\n"),
    encodePktLine(`shallow ${A}\n`),
    DELIM_PKT,
    encodePktLine("wanted-refs\n"),
    encodePktLine(`${B} refs/heads/main\n`),
    DELIM_PKT,
    encodePktLine("packfile\n"),
    ...encodeSideBand(2, text("progress")),
    ...encodeSideBand(1, text("PACK")),
    FLUSH_PKT,
  ]);
  expect(new TextDecoder().decode(await drain(demuxFetchResponse([answer], 2)))).toBe("PACK");
});

it("refuses an answer that is cut short, has no pack, or is an ERR", async () => {
  const kindOf = async (body: Uint8Array, version: 0 | 2) =>
    drain(demuxFetchResponse([body], version)).then(
      () => "none",
      (error: unknown) => (error instanceof FetchPackError ? error.kind : String(error)),
    );
  // The pack starts and the stream ends without the closing flush.
  expect(
    await kindOf(concatBytes([encodePktLine("packfile\n"), ...encodeSideBand(1, text("PACK"))]), 2),
  ).toBe("bad-answer");
  // Cut inside a packet.
  expect(await kindOf(concatBytes([encodePktLine("NAK\n"), text("00")]), 0)).toBe("bad-answer");
  // Acknowledgments that never reach a packfile.
  expect(
    await kindOf(
      concatBytes([encodePktLine("acknowledgments\n"), encodePktLine("NAK\n"), FLUSH_PKT]),
      2,
    ),
  ).toBe("bad-answer");
  expect(await kindOf(concatBytes([encodePktLine("NAK\n"), FLUSH_PKT]), 0)).toBe("bad-answer");
  expect(await kindOf(encodePktLine("ERR upload-pack: not our ref\n"), 2)).toBe("remote");
  expect(await kindOf(encodePktLine("ERR upload-pack: not our ref\n"), 0)).toBe("remote");
});

const V0: UploadAdvertisement = {
  version: 0,
  refs: new Map([["refs/heads/main", A]]),
  peeled: new Map(),
  capabilities: new Set([
    "side-band",
    "side-band-64k",
    "ofs-delta",
    "no-progress",
    "agent=git/2.50",
  ]),
  head: "refs/heads/main",
};

it("writes a classic request with the capabilities the remote offered and at most 256 haves", () => {
  const haves = Array.from({ length: 300 }, (_, index) => index.toString(16).padStart(40, "0"));
  const request = new TextDecoder().decode(
    encodeFetchPackRequest({ wants: [A, B, A], haves, advertisement: V0 }, "test"),
  );
  expect(
    request.startsWith(
      `0061want ${A} side-band-64k ofs-delta no-progress agent=test\n0032want ${B}\n0000`,
    ),
  ).toBe(true);
  expect(request.match(/have /g)).toHaveLength(MAX_FETCH_HAVES);
  expect(request).toContain(`have ${haves[0]}\n`);
  expect(request).not.toContain(`have ${haves[MAX_FETCH_HAVES]}\n`);
  expect(request.endsWith("0009done\n")).toBe(true);

  expect(() => encodeFetchPackRequest({ wants: [], haves: [], advertisement: V0 })).toThrow(
    GitError,
  );
  expect(() =>
    encodeFetchPackRequest({
      wants: [A],
      haves: [],
      advertisement: { ...V0, capabilities: new Set(["ofs-delta"]) },
    }),
  ).toThrow(FetchPackError);
});

it("writes a v2 request", () => {
  const request = new TextDecoder().decode(
    encodeFetchPackRequest(
      {
        wants: [A],
        haves: [C],
        advertisement: {
          ...V0,
          version: 2,
          capabilities: new Set([
            "agent=git/2.50",
            "fetch=shallow",
            "ls-refs=unborn",
            "object-format=sha1",
          ]),
        },
      },
      "test",
    ),
  );
  expect(request).toBe(
    "0012command=fetch\n000fagent=test\n0017object-format=sha1\n0001" +
      `000eofs-delta\n0010no-progress\n0032want ${A}\n0032have ${C}\n0009done\n0000`,
  );
});

it("reads a classic advertisement and a v2 one, with or without the service line", () => {
  const classic = parseUploadAdvertisement(
    encodePktLines([
      "# service=git-upload-pack\n",
      null,
      `${A} HEAD\0multi_ack side-band-64k symref=HEAD:refs/heads/main agent=git/2.50\n`,
      `${A} refs/heads/main\n`,
      `${B} refs/pull/1/head\n`,
      `${B} refs/tags/v1\n`,
      `${C} refs/tags/v1^{}\n`,
      null,
    ]),
  );
  expect(classic.version).toBe(0);
  expect([...classic.refs]).toEqual([
    ["refs/heads/main", A],
    ["refs/tags/v1", B],
  ]);
  expect([...classic.peeled]).toEqual([["refs/tags/v1", C]]);
  expect(classic.head).toBe("refs/heads/main");

  for (const preamble of [["# service=git-upload-pack\n", null], []]) {
    const v2 = parseUploadAdvertisement(
      encodePktLines([
        ...preamble,
        "version 2\n",
        "agent=git/2.50\n",
        "ls-refs=unborn\n",
        "fetch=shallow\n",
        null,
      ]),
    );
    expect(v2.version).toBe(2);
    expect(v2.capabilities.has("ls-refs=unborn")).toBe(true);
  }

  expect(() =>
    parseUploadAdvertisement(encodePktLines(["version 2\n", "object-format=sha256\n", null])),
  ).toThrow(FetchPackError);
  expect(() => parseUploadAdvertisement(text("<html>"))).toThrow(FetchPackError);
});

it("streams the pack as it is read and cancels the answer when the stream is cancelled", async () => {
  let cancelled = false;
  let pulls = 0;
  const parts = [
    concatBytes([encodePktLine("packfile\n"), ...encodeSideBand(1, text("PACK"))]),
    concatBytes(encodeSideBand(1, text("more"))),
  ];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        const next = parts.shift();
        // After the parts the remote goes quiet: a read waits until cancelled.
        if (next === undefined) return new Promise<void>(() => {});
        controller.enqueue(next);
        return undefined;
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const remote: SendPackRemote = {
    url: "https://git.example.test/owner/name.git",
    authorization: null,
    fetch: async () =>
      new Response(body, { headers: { "content-type": "application/x-git-upload-pack-result" } }),
  };
  const pack = await fetchPack(remote, {
    wants: [A],
    haves: [],
    advertisement: { ...V0, version: 2, capabilities: new Set(["fetch"]) },
  });
  // Settling read only as far as the pack's first bytes.
  expect(pulls).toBe(1);
  const reader = pack.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("PACK");
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("more");
  const waiting = reader.read();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await reader.cancel();
  expect(cancelled).toBe(true);
  expect((await waiting).done).toBe(true);
});
