// Git and the forge for `infrawrench git secret`: which repository on
// git.infrawrench.com a checkout is, the credential to call it with, and the
// small local store under `.git/infrawrench/secrets/` (mode 0700, files
// 0600). Git runs through `node:child_process`; nothing here takes a new
// dependency, and none of it prints a value.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export interface GitRun {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

/** Runs git with optional stdin; never throws for a non-zero exit. */
export function runGit(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly input?: string | Uint8Array;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<GitRun> {
  return new Promise((resolvePromise) => {
    const child = spawn("git", [...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", () => resolvePromise({ code: -1, stdout: Buffer.alloc(0), stderr: "" }));
    child.on("close", (code) =>
      resolvePromise({
        code: code ?? -1,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input ?? "");
  });
}

const text = (run: GitRun): string => run.stdout.toString("utf8").trim();

/** The repository's git directory, absolute, or null outside one. */
export async function gitDir(cwd: string): Promise<string | null> {
  const run = await runGit(["rev-parse", "--absolute-git-dir"], { cwd });
  return run.code === 0 ? text(run) : null;
}

export async function gitTop(cwd: string): Promise<string | null> {
  const run = await runGit(["rev-parse", "--show-toplevel"], { cwd });
  return run.code === 0 ? text(run) : null;
}

export async function configGet(cwd: string, key: string): Promise<string | null> {
  const run = await runGit(["config", "--get", key], { cwd });
  return run.code === 0 ? text(run) : null;
}

export async function configSet(cwd: string, key: string, value: string): Promise<void> {
  const run = await runGit(["config", "--local", key, value], { cwd });
  if (run.code !== 0) throw new Error(`git config ${key} failed`);
}

/** A repository on the forge: where its API is. */
export interface ForgeRepo {
  /** `https://ombud.io` */
  readonly origin: string;
  readonly host: string;
  readonly owner: string;
  readonly name: string;
}

/**
 * SSH and legacy hosts that belong to `ombud.io`. The SSH hosts listen on TCP
 * port 22 only (no HTTPS API), and `git.infrawrench.com` redirects cross-origin
 * (which strips Authorization headers on `fetch`), so API calls go straight to
 * `ombud.io`.
 */
const FORGE_HOST_ALIASES: Readonly<Record<string, string>> = {
  "www.ombud.io": "ombud.io",
  "ssh.ombud.io": "ombud.io",
  "git.infrawrench.com": "ombud.io",
  "ssh.git.infrawrench.com": "ombud.io",
};

/**
 * The forge repository a remote URL names: HTTPS (`https://host/owner/repo.git`)
 * or SSH (`git@host:owner/repo.git`, `ssh://git@host[:port]/owner/repo.git`).
 * The API is always HTTPS on the canonical host (with SSH's port dropped).
 */
export function forgeOf(remote: string): ForgeRepo | null {
  let host: string;
  let path: string;
  let scheme = "https:";
  const scp = /^[^@/\s]+@([^:/\s]+):(?!\/)(.+)$/.exec(remote);
  if (scp) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    let url: URL;
    try {
      url = new URL(remote);
    } catch {
      return null;
    }
    if (url.protocol === "ssh:") host = url.hostname;
    else if (url.protocol === "https:" || url.protocol === "http:") {
      host = url.host;
      scheme = url.protocol;
    } else return null;
    path = url.pathname;
  }
  const canonicalHost = FORGE_HOST_ALIASES[host.toLowerCase()] ?? host;
  const parts = path
    .replace(/^\/+/, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length !== 2) return null;
  return {
    origin: `${scheme}//${canonicalHost}`,
    host: canonicalHost,
    owner: parts[0]!,
    name: parts[1]!,
  };
}

/** The repository this checkout's secrets are on: `iwsecret.remote` or `origin`. */
export async function forgeRepo(cwd: string): Promise<ForgeRepo | null> {
  const configured = await configGet(cwd, "iwsecret.url");
  if (configured) return forgeOf(configured);
  const remoteName = (await configGet(cwd, "iwsecret.remote")) ?? "origin";
  const url = await configGet(cwd, `remote.${remoteName}.url`);
  return url ? forgeOf(url) : null;
}

/**
 * The credential the filter calls the forge with: the one `git push` uses
 * for this host (`git credential fill`, never prompting), else
 * `INFRAWRENCH_GIT_TOKEN`. SSH-only checkouts need the token.
 */
export async function forgeCredential(cwd: string, forge: ForgeRepo): Promise<string | null> {
  const fromEnv = process.env["INFRAWRENCH_GIT_TOKEN"];
  const protocol = forge.origin.startsWith("http:") ? "http" : "https";
  // Check the canonical host first, then the previous hostname so tokens saved
  // before the move to ombud.io still authenticate without re-entering them.
  const credentialHosts =
    forge.host.toLowerCase() === "ombud.io" ? [forge.host, "git.infrawrench.com"] : [forge.host];
  for (const host of credentialHosts) {
    const run = await runGit(["credential", "fill"], {
      cwd,
      input: `protocol=${protocol}\nhost=${host}\n\n`,
      env: { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "" },
    });
    if (run.code === 0) {
      const password = /^password=(.*)$/m.exec(run.stdout.toString("utf8"))?.[1];
      if (password) return password;
    }
  }
  return fromEnv && fromEnv.trim() !== "" ? fromEnv.trim() : null;
}

/** The local store: `<git dir>/infrawrench/secrets/`. */
export class LocalSecrets {
  readonly dir: string;

  constructor(gitDirectory: string) {
    this.dir = join(gitDirectory, "infrawrench", "secrets");
  }

  private ensure(sub = ""): string {
    const dir = sub === "" ? this.dir : join(this.dir, sub);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(join(this.dir, ".."), 0o700);
    chmodSync(this.dir, 0o700);
    return dir;
  }

  private write(path: string, value: string): void {
    writeFileSync(path, value, { mode: 0o600 });
    chmodSync(path, 0o600);
  }

  /** The repository's HMAC key a reader's CLI cleans with, kept after the first fetch. */
  readKey(): Uint8Array | null {
    const path = join(this.dir, "key");
    if (!existsSync(path)) return null;
    const raw = Buffer.from(readFileSync(path, "utf8").trim(), "base64");
    return raw.length === 32 ? new Uint8Array(raw) : null;
  }

  writeKey(key: Uint8Array): void {
    this.ensure();
    this.write(join(this.dir, "key"), Buffer.from(key).toString("base64"));
  }

  forgetKey(): void {
    rmSync(join(this.dir, "key"), { force: true });
  }

  /** The blob the server answered for these bytes at this path, so cleaning them again is offline. */
  cleaned(path: string, content: Uint8Array): Uint8Array | null {
    const file = join(this.dir, "clean", digest(path, content));
    return existsSync(file)
      ? new Uint8Array(Buffer.from(readFileSync(file, "utf8"), "base64"))
      : null;
  }

  rememberCleaned(path: string, content: Uint8Array, blob: Uint8Array): void {
    this.write(
      join(this.ensure("clean"), digest(path, content)),
      Buffer.from(blob).toString("base64"),
    );
  }

  /** An object cleaned locally, waiting for the pre-push hook, with the blob ids that name it. */
  queue(object: QueuedObject): void {
    this.write(join(this.ensure("queue"), `${object.id}.json`), JSON.stringify(object));
  }

  queued(): QueuedObject[] {
    const dir = join(this.dir, "queue");
    if (!existsSync(dir)) return [];
    const out: QueuedObject[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        out.push(JSON.parse(readFileSync(join(dir, name), "utf8")) as QueuedObject);
      } catch {
        // A half-written entry is cleaned again next time.
      }
    }
    return out;
  }

  dequeue(id: string): void {
    rmSync(join(this.dir, "queue", `${id}.json`), { force: true });
  }
}

export interface QueuedObject {
  readonly id: string;
  readonly kind: "file" | "value";
  /** Base64. */
  readonly content: string;
  readonly pointer?: string;
  /** Git ids of the committed blobs (pointers or skeletons) that name it. */
  readonly blobs: readonly string[];
}

const digest = (path: string, content: Uint8Array): string =>
  createHash("sha256").update(path).update("\0").update(content).digest("hex");

/** Git's id for a blob. */
export const blobId = (content: Uint8Array): string =>
  createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

export const absolute = (cwd: string, path: string): string =>
  isAbsolute(path) ? path : resolve(cwd, path);
