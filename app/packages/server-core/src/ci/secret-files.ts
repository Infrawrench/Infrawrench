// Terraform pipeline generation asks the forge for the names of secret
// variable files. Only the Pog scheduler can request their contents.
const SHA = /^[0-9a-f]{40}$/;
const FETCH_TIMEOUT_MS = 20_000;
const TOKEN_TTL_SECONDS = 5 * 60;

/** Of `paths`, those directly in `directory` (`""` for the repository's root). */
export function secretFilesIn(paths: readonly string[], directory: string): string[] {
  const prefix = directory === "" ? "" : `${directory}/`;
  return paths.filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"));
}

/**
 * Lists the secret files directly in a directory at a commit: the forge's
 * Worker answers from its own repository reader, the app over HTTP
 * ({@link listSecretFiles}).
 */
export type SecretFileLister = (sha: string, directory: string) => Promise<string[]>;

/**
 * The secret files directly in `directory` (`""` for the root) at `sha`,
 * by path: what the forge's listing route answers to a plain read token. No
 * plaintext. For the Terraform pipeline generator, which names a
 * workspace's secret `*.tfvars` (`terraform.ts`).
 */
export async function listSecretFiles(
  repo: { gitRepositoryId: string },
  sha: string,
  directory: string,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  if (!SHA.test(sha)) return [];
  const { gitBaseUrl, mintGitJobToken } = await import("./source.js");
  const token = await mintGitJobToken(repo.gitRepositoryId, "terraform-secret-files", {
    ttlSeconds: TOKEN_TTL_SECONDS,
  });
  const res = await fetcher(`${gitBaseUrl()}/-/ci/secret-files/list`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "infrawrench-ci",
    },
    body: JSON.stringify({ commit: sha, directory }),
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      `ombud.io answered ${res.status} for the secret files of ${directory || "the root"}`,
    );
  }
  const body = (await res.json().catch(() => null)) as { files?: unknown } | null;
  if (!Array.isArray(body?.files)) return [];
  return secretFilesIn(
    (body.files as unknown[])
      .map((f) => (typeof f === "object" && f !== null ? (f as { path?: unknown }).path : null))
      .filter((p): p is string => typeof p === "string"),
    directory,
  );
}
