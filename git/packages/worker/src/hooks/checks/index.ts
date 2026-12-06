/**
 * The built-in checks, one per `HookCheck` of the contract: a check listed
 * there without a runner here does not compile. What each one does is its
 * own module's comment; what the settings page says about it is the
 * contract's `HOOK_CHECK_INFO`.
 */
import {
  HOOK_TOOL_PREFIX,
  type HookCheck,
  type HookTool,
} from "@infrawrench/git-contract/schemas/hooks";
import { gofmt } from "./gofmt";
import { conflictMarkers, json } from "./native";
import { prettier } from "./prettier";
import { toolRunner } from "./tool";
import type { HookRunner } from "./types";
import { typescript } from "./typescript";

export const BUILT_IN_CHECKS: Readonly<Record<HookCheck, HookRunner>> = {
  prettier,
  typescript,
  gofmt,
  "conflict-markers": conflictMarkers,
  json,
};

const isBuiltIn = (uses: string): uses is HookCheck => Object.hasOwn(BUILT_IN_CHECKS, uses);

/** What a rule's `uses` runs among a repository's tools, or null when it names nothing. */
export function runnerFor(uses: string, tools: readonly HookTool[]): HookRunner | null {
  if (isBuiltIn(uses)) return BUILT_IN_CHECKS[uses];
  if (!uses.startsWith(HOOK_TOOL_PREFIX)) return null;
  const tool = tools.find((candidate) => candidate.id === uses.slice(HOOK_TOOL_PREFIX.length));
  return tool ? toolRunner(tool) : null;
}

export type { HookEnv, HookFile, HookProblem, HookRunner } from "./types";
