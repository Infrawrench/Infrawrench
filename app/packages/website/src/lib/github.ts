type GhAsset = {
  id: number;
  name: string;
  size: number;
  content_type: string;
  updated_at: string;
};

type GhRelease = {
  tag_name: string;
  name: string | null;
  body: string | null;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
  assets: GhAsset[];
};

const UA = "infrawrench-website";

type GhEnv = {
  /** Optional: raises the GitHub rate limit. The repo is public, so calls work without it. */
  GITHUB_TOKEN?: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
};

function ghHeaders(env: GhEnv, accept: string, anonymous: boolean): HeadersInit {
  const token = env.GITHUB_TOKEN?.trim();
  return {
    ...(token && !anonymous ? { Authorization: `Bearer ${token}` } : {}),
    Accept: accept,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": UA,
  };
}

/**
 * The repository is public, so every call here works unauthenticated (at a lower
 * rate limit). A token is optional: without one we go straight out anonymously,
 * and if a configured token is rejected (expired, or the placeholder that ships
 * in .dev.vars.example) we retry anonymously rather than failing the request.
 */
async function ghFetch(env: GhEnv, url: string, accept: string): Promise<Response> {
  const token = env.GITHUB_TOKEN?.trim();
  const res = await fetch(url, { headers: ghHeaders(env, accept, false) });
  if (res.status !== 401 || !token) return res;
  return fetch(url, { headers: ghHeaders(env, accept, true) });
}

const JSON_ACCEPT = "application/vnd.github+json";

export async function fetchLatestRelease(env: GhEnv): Promise<GhRelease> {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/releases/latest`;
  const res = await ghFetch(env, url, JSON_ACCEPT);
  if (!res.ok) {
    throw new GhError(`Failed to fetch latest release: ${res.status}`, res.status);
  }
  return (await res.json()) as GhRelease;
}

export async function fetchReleaseByTag(env: GhEnv, tag: string): Promise<GhRelease> {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/releases/tags/${encodeURIComponent(tag)}`;
  const res = await ghFetch(env, url, JSON_ACCEPT);
  if (!res.ok) {
    throw new GhError(`Failed to fetch release ${tag}: ${res.status}`, res.status);
  }
  return (await res.json()) as GhRelease;
}

export async function fetchAssetStream(env: GhEnv, assetId: number): Promise<Response> {
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/releases/assets/${assetId}`;
  return ghFetch(env, url, "application/octet-stream");
}

export class GhError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "GhError";
  }
}

export type PlatformKey =
  | "macos-arm64"
  | "macos-x64"
  | "windows-x64"
  | "windows-arm64"
  | "linux-x64-appimage"
  | "linux-arm64-appimage"
  | "linux-x64-deb"
  | "linux-arm64-deb"
  | "linux-x64-snap";

export function classifyAsset(name: string): PlatformKey | null {
  const n = name.toLowerCase();
  // The release also contains CLI-only Debian packages, often listed first.
  if (n.startsWith("infrawrench-cli_")) return null;

  if (n.endsWith(".dmg")) {
    if (n.includes("arm64")) return "macos-arm64";
    if (n.includes("x64") || n.includes("x86_64") || n.includes("intel")) return "macos-x64";
    return null;
  }

  if (n.endsWith(".exe")) {
    if (n.includes("arm64")) return "windows-arm64";
    if (n.includes("x64") || n.includes("x86_64") || n.includes("amd64")) return "windows-x64";
    return null;
  }

  if (n.endsWith(".appimage")) {
    if (n.includes("arm64") || n.includes("aarch64")) return "linux-arm64-appimage";
    return "linux-x64-appimage";
  }

  if (n.endsWith(".deb")) {
    if (n.includes("arm64") || n.includes("aarch64")) return "linux-arm64-deb";
    return "linux-x64-deb";
  }

  if (n.endsWith(".snap")) {
    return "linux-x64-snap";
  }

  return null;
}

export function versionFromTag(tag: string): string {
  return tag.startsWith("v") ? tag.slice(1) : tag;
}
