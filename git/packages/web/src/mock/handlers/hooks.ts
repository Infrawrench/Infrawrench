/**
 * Settings > Hooks in the mock: the document is kept as saved, and every
 * built-in check is listed as the worker lists it, all available. Nothing
 * runs, since the mock has no pushes.
 */
import {
  HOOK_CHECK_INFO,
  HOOK_CHECKS,
  HOOK_TOOL_PREFIX,
  type HookRule,
  type HookSettings,
  type HookTool,
} from "@infrawrench/git-contract";
import { defineMockHandlers, unprocessable, type Mutable } from "../define";
import { findRepository, requireUser, type RepositoryRecord } from "../db";
import { daysAgo, newId, person } from "../settings-data";

type Stored = Mutable<Pick<HookSettings, "rules" | "tools" | "updatedAt" | "updatedBy">>;

const VERSIONS: Partial<Record<string, string>> = {
  prettier: "3.9.6",
  typescript: "7.1.0",
  gofmt: "1.27.3",
};

const store = new Map<string, Stored>();

const seed = (repo: RepositoryRecord): Stored =>
  `${repo.owner.slug}/${repo.name}` === "acme/infra"
    ? {
        rules: [
          {
            id: "hook_1",
            name: null,
            uses: "prettier",
            paths: ["**/*.{ts,tsx,json,md,yaml}"],
            exclude: ["vendor/**"],
            mode: "block",
            enabled: true,
          },
          {
            id: "hook_2",
            name: "Go format",
            uses: "gofmt",
            paths: ["**/*.go"],
            exclude: [],
            mode: "warn",
            enabled: true,
          },
        ],
        tools: [],
        updatedAt: daysAgo(3),
        updatedBy: person("mara"),
      }
    : { rules: [], tools: [], updatedAt: null, updatedBy: null };

const hooksOf = (repo: RepositoryRecord): Stored => {
  let found = store.get(repo.id);
  if (!found) store.set(repo.id, (found = seed(repo)));
  return found;
};

const view = (stored: Stored): HookSettings => ({
  checks: HOOK_CHECKS.map((id) => ({
    id,
    label: HOOK_CHECK_INFO[id].label,
    description: HOOK_CHECK_INFO[id].description,
    runtime: HOOK_CHECK_INFO[id].runtime,
    defaultPaths: [...HOOK_CHECK_INFO[id].defaultPaths],
    available: true,
    unavailableReason: null,
    version: VERSIONS[id] ?? null,
  })),
  ...structuredClone(stored),
});

export default defineMockHandlers({
  hooks: {
    get: ({ params }) => view(hooksOf(findRepository(params.owner, params.repo))),
    update: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      const updatedBy = requireUser();
      const tools: HookTool[] = payload.tools.map((tool) => ({ ...tool, args: [...tool.args] }));
      const ids = new Set(tools.map((tool) => tool.id));
      const current = hooksOf(repo);
      const known = new Set(current.rules.map((rule) => rule.id));
      const rules: HookRule[] = payload.rules.map((rule, index) => {
        const builtIn = (HOOK_CHECKS as readonly string[]).includes(rule.uses);
        const tool =
          rule.uses.startsWith(HOOK_TOOL_PREFIX) &&
          ids.has(rule.uses.slice(HOOK_TOOL_PREFIX.length));
        if (!builtIn && !tool) {
          throw unprocessable(
            `Rule ${index + 1} uses ${rule.uses}, which is not a check or a tool here`,
          );
        }
        return {
          id: rule.id !== undefined && known.has(rule.id) ? rule.id : newId("hook"),
          name: rule.name ?? null,
          uses: rule.uses,
          paths: [...rule.paths],
          exclude: [...(rule.exclude ?? [])],
          mode: rule.mode ?? "block",
          enabled: rule.enabled ?? true,
        };
      });
      const next: Stored = { rules, tools, updatedAt: new Date().toISOString(), updatedBy };
      store.set(repo.id, next);
      return view(next);
    },
  },
});
