// The forge's secret routes (`/api/repos/:owner/:repo/secrets/*`), as the
// filter calls them. Answers are read leniently: a newer server may add
// fields. A failure is a `ForgeError` saying what happened in words; no
// error carries a credential or a value.
import type { ForgeRepo } from "./repo";

export type SecretAccess = "none" | "write" | "read";

export class ForgeError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "ForgeError";
  }
}

export interface SmudgedFile {
  readonly path: string;
  readonly mode: "file" | "structured" | null;
  readonly content: Uint8Array | null;
  readonly purged: boolean;
  readonly missing: boolean;
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

export class ForgeClient {
  constructor(
    readonly repo: ForgeRepo,
    private readonly credential: string | null,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private url(path: string): string {
    return `${this.repo.origin}/api/repos/${encodeURIComponent(this.repo.owner)}/${encodeURIComponent(this.repo.name)}${path}`;
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path), {
        method,
        headers: {
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(this.credential ? { Authorization: `Bearer ${this.credential}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ForgeError(`could not reach ${this.repo.host}`, null);
    }
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const said = (parsed as { error?: unknown } | null)?.error;
      throw new ForgeError(
        typeof said === "string" ? said : `${this.repo.host} answered ${response.status}`,
        response.status,
      );
    }
    return parsed;
  }

  async access(): Promise<SecretAccess> {
    const body = (await this.call("GET", "/secrets/access")) as { access?: unknown };
    return body.access === "read" || body.access === "write" ? body.access : "none";
  }

  async key(): Promise<Uint8Array> {
    const body = (await this.call("GET", "/secrets/key")) as { key?: unknown };
    if (typeof body.key !== "string") throw new ForgeError("the forge sent no key", null);
    return unb64(body.key);
  }

  async clean(path: string, content: Uint8Array, whole: boolean): Promise<Uint8Array> {
    const body = (await this.call("POST", "/secrets/clean", {
      path,
      content: b64(content),
      ...(whole ? { whole: true } : {}),
    })) as { blob?: unknown };
    if (typeof body.blob !== "string") throw new ForgeError("the forge sent no blob", null);
    return unb64(body.blob);
  }

  async upload(
    objects: ReadonlyArray<{ id: string; kind: string; content: string; pointer?: string }>,
  ): Promise<{ stored: string[]; refused: Array<{ id: string; reason: string }> }> {
    const body = (await this.call("POST", "/secrets/objects", { objects })) as {
      stored?: unknown;
      refused?: unknown;
    };
    return {
      stored: Array.isArray(body.stored)
        ? body.stored.filter((id): id is string => typeof id === "string")
        : [],
      refused: Array.isArray(body.refused)
        ? (body.refused as Array<{ id: string; reason: string }>)
        : [],
    };
  }

  async smudge(files: ReadonlyArray<{ path: string; blob: Uint8Array }>): Promise<SmudgedFile[]> {
    const body = (await this.call("POST", "/secrets/smudge", {
      files: files.map((file) => ({ path: file.path, blob: b64(file.blob) })),
    })) as { files?: unknown };
    const answered = Array.isArray(body.files)
      ? (body.files as Array<Record<string, unknown>>)
      : [];
    return answered.map((file) => ({
      path: String(file["path"] ?? ""),
      mode: file["mode"] === "file" || file["mode"] === "structured" ? file["mode"] : null,
      content: typeof file["content"] === "string" ? unb64(file["content"]) : null,
      purged: file["purged"] === true,
      missing: file["missing"] === true,
    }));
  }
}
