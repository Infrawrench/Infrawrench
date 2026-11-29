import { UPLOAD_LIMITS, parseUploadFilePath } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import type { RepoAccess } from "../../auth/access";
import type { Principal } from "../../auth/principal";
import { type UploadsDeps, type UploadsRepository, handleUpload, serveUpload } from "../route";
import { type UploadBucket, parseRange, uploadKey } from "../store";

const ORIGIN = "https://git.example.test";
const REPO_ID = "3f2c1a9e-0000-4000-8000-000000000001";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MP4_HEAD = [0, 0, 0, 20, ..."ftypisom".split("").map((c) => c.charCodeAt(0)), 0, 0, 2, 0];

const PERSON: Principal = {
  kind: "user",
  userId: "user-1",
  via: "session",
  scopes: null,
  credentialId: null,
};
const AGENT: Principal = {
  kind: "job",
  repositoryId: REPO_ID,
  write: false,
  runId: null,
  agentRef: "refs/heads/feature",
};

interface Stored {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
  readonly meta: Record<string, string>;
}

const fakeBucket = () => {
  const objects = new Map<string, Stored>();
  const bucket: UploadBucket = {
    async put(key, value, options) {
      // Read the whole stream as the bucket would: one that errors fails the put.
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      objects.set(key, {
        bytes,
        contentType: options.httpMetadata.contentType,
        meta: options.customMetadata,
      });
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { size: object.bytes.byteLength } : null;
    },
    async get(key, options) {
      const object = objects.get(key);
      if (!object) return null;
      const bytes = options
        ? object.bytes.subarray(options.range.offset, options.range.offset + options.range.length)
        : object.bytes;
      return { size: object.bytes.byteLength, body: new Response(bytes).body! };
    },
  };
  return { bucket, objects };
};

interface Setup {
  readonly principal?: Principal;
  readonly refused?: boolean;
  readonly access?: RepoAccess;
  readonly archived?: boolean;
  readonly exists?: boolean;
  readonly limited?: boolean;
}

const deps = (setup: Setup = {}, store = fakeBucket()) => {
  const repository = (): UploadsRepository | null =>
    setup.exists === false
      ? null
      : { id: REPO_ID, archived: setup.archived ?? false, access: setup.access ?? "read" };
  const value: UploadsDeps = {
    origin: ORIGIN,
    bucket: store.bucket,
    directory: {
      authenticate: async () => ({
        principal: setup.principal ?? PERSON,
        refused: setup.refused ?? false,
        setCookies: ["iwg-session=refreshed"],
      }),
      admit: async () =>
        setup.limited ? new Response("Too Many Requests", { status: 429 }) : null,
      byPath: async () => repository(),
      byId: async (id) => (id === REPO_ID ? repository() : null),
    },
  };
  return { deps: value, ...store };
};

const ROUTE = { owner: "acme", repo: "infra", rest: [] as string[] };

const upload = (
  body: Uint8Array<ArrayBuffer> | null,
  options: { name?: string; length?: string | null } = {},
): Request => {
  const headers = new Headers();
  const length = options.length === undefined ? String(body?.byteLength ?? 0) : options.length;
  if (length !== null) headers.set("content-length", length);
  const url = `${ORIGIN}/acme/infra/uploads${options.name ? `?name=${encodeURIComponent(options.name)}` : ""}`;
  return new Request(url, { method: "POST", headers, ...(body ? { body } : {}) });
};

const file = (head: readonly number[], size: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(size);
  bytes.set(head);
  for (let i = head.length; i < size; i++) bytes[i] = i % 251;
  return bytes;
};

describe("POST /:owner/:repo/uploads", () => {
  it("keeps a file as what its bytes are and answers the Markdown that shows it", async () => {
    const { deps: d, objects } = deps();
    const bytes = file(PNG, 5000);
    const response = await handleUpload(upload(bytes, { name: "Login page.png" }), ROUTE, d);
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBe("iwg-session=refreshed");
    const answer = (await response.json()) as Record<string, unknown>;
    expect(answer).toMatchObject({ kind: "image", type: "image/png", size: 5000 });
    const parsed = parseUploadFilePath(String(answer["url"]));
    expect(parsed).toMatchObject({ repositoryId: REPO_ID, extension: "png" });
    expect(answer["absoluteUrl"]).toBe(`${ORIGIN}${String(answer["url"])}`);
    expect(answer["markdown"]).toBe(`![Login page](${String(answer["url"])})`);
    const stored = objects.get(uploadKey(REPO_ID, parsed!.name))!;
    expect(stored.contentType).toBe("image/png");
    expect(stored.bytes).toEqual(bytes);
    expect(stored.meta).toEqual({ uploadedBy: "user:user-1" });
  });

  it("takes a video larger than any image", async () => {
    const { deps: d } = deps();
    const size = UPLOAD_LIMITS.imageBytes + 1;
    const response = await handleUpload(upload(file(MP4_HEAD, size)), ROUTE, d);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "video", type: "video/mp4", size });
  });

  it("takes an agent's token for this repository", async () => {
    const { deps: d, objects } = deps({ principal: AGENT });
    const response = await handleUpload(upload(file(PNG, 100)), ROUTE, d);
    expect(response.status).toBe(201);
    expect([...objects.values()][0]!.meta).toEqual({ uploadedBy: "agent:refs/heads/feature" });
  });

  it.each([
    ["an SVG", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 415],
    ["HTML", new TextEncoder().encode("<!doctype html><script>alert(1)</script>"), 415],
  ])("refuses %s, whatever it is called", async (_name, bytes, status) => {
    const { deps: d, objects } = deps();
    const response = await handleUpload(upload(bytes, { name: "shot.png" }), ROUTE, d);
    expect(response.status).toBe(status);
    expect(objects.size).toBe(0);
  });

  it("refuses an image over its limit before storing anything", async () => {
    const { deps: d, objects } = deps();
    const response = await handleUpload(
      upload(file(PNG, 64), { length: String(UPLOAD_LIMITS.imageBytes + 1) }),
      ROUTE,
      d,
    );
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: string }).error).toBe(
      "An image must be 10 MB or smaller",
    );
    expect(objects.size).toBe(0);
  });

  it("refuses anything over the video limit from its length alone", async () => {
    const { deps: d } = deps();
    const response = await handleUpload(
      upload(file(MP4_HEAD, 64), { length: String(UPLOAD_LIMITS.videoBytes + 1) }),
      ROUTE,
      d,
    );
    expect(response.status).toBe(413);
  });

  it("asks for the length", async () => {
    const { deps: d } = deps();
    expect((await handleUpload(upload(file(PNG, 100), { length: null }), ROUTE, d)).status).toBe(
      411,
    );
    expect((await handleUpload(upload(null, { length: "0" }), ROUTE, d)).status).toBe(411);
  });

  it.each([
    ["longer", "100"],
    ["shorter", "5000"],
  ])("keeps nothing of a body %s than it said", async (_how, length) => {
    const { deps: d, objects } = deps();
    const response = await handleUpload(upload(file(PNG, 1000), { length }), ROUTE, d);
    expect(response.status).toBe(400);
    expect(objects.size).toBe(0);
  });

  it("needs someone signed in", async () => {
    const { deps: d } = deps({ principal: { kind: "anonymous" } });
    expect((await handleUpload(upload(file(PNG, 100)), ROUTE, d)).status).toBe(401);
    const refused = deps({ refused: true });
    expect((await handleUpload(upload(file(PNG, 100)), ROUTE, refused.deps)).status).toBe(401);
  });

  it("answers a repository the caller cannot read as a missing one", async () => {
    const hidden = await handleUpload(upload(file(PNG, 100)), ROUTE, deps({ access: "none" }).deps);
    const missing = await handleUpload(upload(file(PNG, 100)), ROUTE, deps({ exists: false }).deps);
    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await hidden.json()).toEqual(await missing.json());
  });

  it("refuses keys that never write text, and archived repositories", async () => {
    const key: Principal = {
      kind: "api-key",
      apiKeyId: "k",
      organizationId: "o",
      userId: "u",
      permissions: ["*"],
    };
    expect(
      (await handleUpload(upload(file(PNG, 100)), ROUTE, deps({ principal: key }).deps)).status,
    ).toBe(403);
    const workspace: Principal = { ...AGENT, agentRef: null, workspaceId: "w" };
    expect(
      (await handleUpload(upload(file(PNG, 100)), ROUTE, deps({ principal: workspace }).deps))
        .status,
    ).toBe(403);
    expect(
      (await handleUpload(upload(file(PNG, 100)), ROUTE, deps({ archived: true }).deps)).status,
    ).toBe(403);
  });

  it("is counted against the caller's budget", async () => {
    const response = await handleUpload(
      upload(file(PNG, 100)),
      ROUTE,
      deps({ limited: true }).deps,
    );
    expect(response.status).toBe(429);
  });

  it("answers only POST, and only at the repository's own path", async () => {
    const { deps: d } = deps();
    const get = new Request(`${ORIGIN}/acme/infra/uploads`);
    expect((await handleUpload(get, ROUTE, d)).status).toBe(405);
    expect((await handleUpload(upload(file(PNG, 100)), { ...ROUTE, rest: ["x"] }, d)).status).toBe(
      404,
    );
  });
});

describe("GET /-/uploads/:repositoryId/:name", () => {
  const stored = async (setup: Setup = {}) => {
    const store = fakeBucket();
    const writer = deps({}, store);
    const bytes = file(MP4_HEAD, 1000);
    const answer = (await (await handleUpload(upload(bytes), ROUTE, writer.deps)).json()) as {
      url: string;
    };
    return { bytes, url: answer.url, reader: deps(setup, store).deps };
  };
  const get = (url: string, headers: Record<string, string> = {}, method = "GET") =>
    new Request(`${ORIGIN}${url}`, { method, headers });

  it("serves the file to a reader of its repository, as its type and nothing more", async () => {
    const { bytes, url, reader } = await stored();
    const response = await serveUpload(get(url), reader);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "video/mp4",
      "content-length": "1000",
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, max-age=31536000, immutable",
    });
  });

  it("answers someone who cannot read the repository exactly as for a file that is not there", async () => {
    const { url, reader } = await stored({ access: "none" });
    const hidden = await serveUpload(get(url), reader);
    const missing = await serveUpload(
      get(url.replace(/[0-9a-f]{32}/, "0".repeat(32))),
      (await stored()).reader,
    );
    const otherRepo = await serveUpload(
      get(url.replace(REPO_ID, "00000000-0000-4000-8000-000000000000")),
      (await stored()).reader,
    );
    for (const response of [hidden, missing, otherRepo]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not Found\n");
    }
  });

  it("serves a range, as a browser asks for a video", async () => {
    const { bytes, url, reader } = await stored();
    const response = await serveUpload(get(url, { range: "bytes=100-199" }), reader);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 100-199/1000");
    expect(response.headers.get("content-length")).toBe("100");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.subarray(100, 200));

    const tail = await serveUpload(get(url, { range: "bytes=-10" }), reader);
    expect(tail.headers.get("content-range")).toBe("bytes 990-999/1000");
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.subarray(990));

    const past = await serveUpload(get(url, { range: "bytes=5000-" }), reader);
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */1000");
  });

  it("answers HEAD with the length and no body", async () => {
    const { url, reader } = await stored();
    const response = await serveUpload(get(url, {}, "HEAD"), reader);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("1000");
    expect(await response.text()).toBe("");
  });

  it("refuses a path that is not an upload's, and a refused credential", async () => {
    const { url, reader } = await stored();
    expect((await serveUpload(get("/-/uploads/x/y.svg"), reader)).status).toBe(404);
    expect((await serveUpload(get(url, {}, "DELETE"), reader)).status).toBe(405);
    expect((await serveUpload(get(url), deps({ refused: true }).deps)).status).toBe(401);
  });
});

describe("parseRange", () => {
  it.each([
    [null, null],
    ["bytes=0-0", { offset: 0, length: 1 }],
    ["bytes=0-", { offset: 0, length: 100 }],
    ["bytes=90-500", { offset: 90, length: 10 }],
    ["bytes=-500", { offset: 0, length: 100 }],
    ["bytes=-0", "unsatisfiable"],
    ["bytes=100-", "unsatisfiable"],
    ["bytes=5-1", null],
    ["bytes=0-1,5-6", null],
    ["items=0-1", null],
    ["bytes=-", null],
  ])("reads %s of 100 bytes", (header, expected) => {
    expect(parseRange(header, 100)).toEqual(expected);
  });
});
