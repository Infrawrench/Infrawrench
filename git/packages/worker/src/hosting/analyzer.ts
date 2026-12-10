/**
 * Repository snapshot loader and AI-assisted `.infrawrench/deploy.yml`
 * generator for one-click hosting.
 *
 * Reads the root tree and key manifest files via `RepoReader`, runs the
 * deterministic static analyzer from `@infrawrench/git-hosting`, and when
 * `useAi` is requested and Anthropic/Cloudflare AI Gateway is configured,
 * asks Claude to refine the `.infrawrench/deploy.yml` mapping (gracefully
 * falling back to the deterministic baseline if AI is unavailable).
 */
import {
  analyzeRepository,
  buildDeployAnalysisPrompt,
  parseAiDeployResponse,
  type RepoAnalysis,
  type RepoSnapshot,
} from "@infrawrench/git-hosting";
import { anthropicClient, isAnthropicConfigured } from "@infrawrench/server-core/anthropic-client";
import type { RepoReader } from "../repo/reader";

const MANIFEST_FILES = [
  "package.json",
  "wrangler.jsonc",
  "wrangler.json",
  "wrangler.toml",
  "next.config.ts",
  "next.config.mjs",
  "next.config.js",
  "astro.config.mjs",
  "astro.config.ts",
  "vite.config.ts",
  "vite.config.js",
  "drizzle.config.ts",
  "prisma/schema.prisma",
  "Dockerfile",
  "requirements.txt",
  "pyproject.toml",
  ".infrawrench/deploy.yml",
] as const;

export async function readRepositorySnapshot(
  reader: RepoReader,
  ref?: string,
): Promise<RepoSnapshot> {
  const files: string[] = [];
  const contents: Record<string, string> = {};

  try {
    const root = await reader.tree({ ref, path: "", lastCommits: false });
    const subdirs: string[] = [];
    for (const entry of root.entries) {
      files.push(entry.path);
      if (
        entry.type === "tree" &&
        ["src", "app", "prisma", "migrations", "db", "drizzle", ".infrawrench"].includes(entry.name)
      ) {
        subdirs.push(entry.path);
      }
    }
    for (const dir of subdirs) {
      const sub = await reader.tree({ ref, path: dir, lastCommits: false }).catch(() => null);
      if (!sub) continue;
      for (const entry of sub.entries) files.push(entry.path);
    }
  } catch {
    // Empty repo or missing ref: return empty snapshot
    return { files: [], contents: {} };
  }

  const fileSet = new Set(files);
  for (const path of MANIFEST_FILES) {
    if (!fileSet.has(path)) continue;
    try {
      const blob = await reader.blob({ ref, path, lastCommit: false });
      if (blob.text !== null) {
        contents[path] = blob.text;
      }
    } catch {
      // Skip unreadable or binary files
    }
  }

  return { files, contents };
}

export async function analyzeRepositoryForHosting(params: {
  readonly reader: RepoReader;
  readonly ref?: string | undefined;
  readonly useAi?: boolean | undefined;
}): Promise<RepoAnalysis & { readonly usedAi: boolean }> {
  const snapshot = await readRepositorySnapshot(params.reader, params.ref);
  const baseline = analyzeRepository(snapshot);

  if (!params.useAi || !isAnthropicConfigured()) {
    return { ...baseline, usedAi: false };
  }

  try {
    const prompt = buildDeployAnalysisPrompt(snapshot, baseline);
    const client = anthropicClient({ timeout: 25_000 });
    const message = await client.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 2048,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
    });
    const text = message.content
      .filter((b) => b.type === "text")
      .map((b) => ("text" in b && typeof b.text === "string" ? b.text : ""))
      .join("\n");
    const refined = parseAiDeployResponse(text);
    return {
      ...baseline,
      runtime: refined.config.runtime,
      framework: refined.config.framework ?? baseline.framework,
      config: refined.config,
      yaml: refined.yaml,
      usedAi: true,
      notes: [
        ...baseline.notes,
        "Refined .infrawrench/deploy.yml with AI analysis of repository manifests and routes.",
      ],
    };
  } catch {
    // Never block one-click deploy when AI is rate-limited or returns unexpected output
    return { ...baseline, usedAi: false };
  }
}
