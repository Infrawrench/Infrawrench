/**
 * Keeping secret files' values out of what agents write to the forge, in
 * case an agent slips: every trace entry and finding is masked against the
 * plaintext values of the secret files at the branch's head before it is
 * stored, as exact matches of {@link MIN_SECRET_VALUE} or more characters,
 * the way CI's `Masker` treats a secret (`maskSecrets` already catches what
 * looks like a credential). A masked entry says so, so a reviewer knows.
 *
 * The values are read in this request only and never stored or logged.
 *
 * Listing a commit's secret files walks every directory of it, which on a
 * monorepo whose Durable Object has just woken took minutes the first time,
 * and an agent's `record_trace` waited on it with no answer at all. So the
 * values are waited for at most {@link SECRET_VALUES_WAIT_MS}: past that the
 * write is refused with {@link SecretValuesPending} (nothing is kept, so
 * sending it again stores it once), never stored unmasked. The walk carries
 * on in the object, which keeps its answer, so the next try finds it.
 */
import { ServiceUnavailable } from "@infrawrench/git-contract/http/errors";
import { MASK } from "./masking";
import type { RepoReader } from "../repo/reader";

/** The shortest value masked: shorter ones match ordinary words. */
export const MIN_SECRET_VALUE = 8;

export const SECRET_MASK_NOTE = "(The forge masked a value from a secret file here.)";

/** Every value worth masking in one secret file's plaintext and the blob it was cleaned to. */
export function valuesOf(mode: "file" | "structured", plaintext: string): string[] {
  const out = new Set<string>();
  const add = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed.length >= MIN_SECRET_VALUE) out.add(trimmed);
  };
  if (mode === "file") add(plaintext);
  for (const line of plaintext.split(/\r?\n/)) {
    add(line);
    // `key: value`, `"key": "value",`, `KEY=value`: the value, with and without its quotes.
    const value =
      /^\s*(?:-\s+)?(?:export\s+)?(?:"[^"]*"|'[^']*'|[^:=#\s][^:=#]*?)\s*[:=]\s*(.+?)\s*,?\s*$/.exec(
        line,
      )?.[1];
    if (value) {
      add(value);
      add(value.replace(/^["']|["']$/g, ""));
    } else if (mode === "structured") {
      // Trimmed first, so an indented array item loses its quotes too.
      add(
        line
          .trim()
          .replace(/^-\s+/, "")
          .replace(/^["']|["'],?$/g, ""),
      );
    }
  }
  return [...out];
}

/** How long a write waits for the values it is masked with. */
export const SECRET_VALUES_WAIT_MS = 15_000;

/** The secret files were still being listed when the wait ran out. */
export class SecretValuesPending extends Error {
  constructor() {
    super("The secret files were still being listed");
    this.name = "SecretValuesPending";
  }
}

/**
 * The values a write about `ref` is masked with, for an API handler: a 503
 * `secret_files_pending` when they are not known in time, and none when they
 * cannot be read at all (a branch nobody has pushed has no secret files).
 */
export async function valuesToMaskWith(reader: RepoReader, ref: string): Promise<string[]> {
  try {
    return await secretValuesAt(reader, ref);
  } catch (error) {
    if (error instanceof SecretValuesPending) {
      throw new ServiceUnavailable({
        error:
          "The forge is still listing this branch's secret files, which everything recorded is masked with. Nothing was kept: send the same request again in a minute.",
        code: "secret_files_pending",
      });
    }
    return [];
  }
}

/**
 * The values of every secret file at a ref, longest first. Empty when it has
 * none. Throws {@link SecretValuesPending} when they are not known within
 * `waitMs`; a caller that treats a failure as "no values" must not treat
 * this one so.
 */
export async function secretValuesAt(
  reader: RepoReader,
  ref: string,
  waitMs = SECRET_VALUES_WAIT_MS,
): Promise<string[]> {
  const reading = readSecretValues(reader, ref);
  // Whatever comes of it once nobody waits is the object's to keep.
  reading.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SecretValuesPending()), waitMs);
  });
  try {
    return await Promise.race([reading, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function readSecretValues(reader: RepoReader, ref: string): Promise<string[]> {
  const { files } = await reader.secretFiles({ ref }).catch(() => ({ files: [] }));
  if (files.length === 0) return [];
  const revealed = await reader.revealSecrets({
    commit: ref,
    paths: files.slice(0, 100).map((file) => file.path),
  });
  const values = new Set<string>();
  for (const file of revealed) {
    if (file.content === null || file.mode === null) continue;
    for (const value of valuesOf(file.mode, new TextDecoder().decode(file.content)))
      values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** `text` with every value replaced, and whether anything was. */
export function maskValues(
  text: string,
  values: readonly string[],
): { text: string; masked: boolean } {
  let out = text;
  for (const value of values) if (out.includes(value)) out = out.split(value).join(MASK);
  return { text: out, masked: out !== text };
}

/**
 * Every string in a payload masked; `noteOn` names the field of each object
 * whose masking it notes in. Answers the payload and whether it changed.
 */
export function maskPayload<T>(
  value: T,
  values: readonly string[],
  noteOn = "body",
): { value: T; masked: boolean } {
  if (values.length === 0) return { value, masked: false };
  let any = false;
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const result = maskValues(node, values);
      any ||= result.masked;
      return result.text;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === "object") {
      const before = any;
      any = false;
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node)) out[key] = walk(child);
      if (any && typeof out[noteOn] === "string")
        out[noteOn] = `${out[noteOn] as string}\n\n${SECRET_MASK_NOTE}`;
      any ||= before;
      return out;
    }
    return node;
  };
  const masked = walk(value) as T;
  return { value: masked, masked: any };
}
