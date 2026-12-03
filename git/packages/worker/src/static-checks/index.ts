/**
 * The forge's static checks, by kind. The contract's `STATIC_CHECK_KINDS` is
 * the list; a kind there with no module here does not compile.
 *
 * Adding one: a module beside this file, a line below, and the kind with its
 * `STATIC_CHECK_INFO` entry (and its options in `StaticCheckOptions`) in
 * `@infrawrench/git-contract`. Nothing else names a kind.
 */
import {
  STATIC_CHECK_INFO,
  STATIC_CHECK_KINDS,
  type StaticCheckKind,
} from "@infrawrench/git-contract";
import { Schema } from "effect";
import { crypto } from "./crypto";
import type { StaticCheck } from "./types";

export type { StaticCheck, StaticContext, StaticResult } from "./types";

// Each module is typed by its own options; the registry holds them as checks of any.
export const STATIC_CHECKS: Readonly<Record<StaticCheckKind, StaticCheck>> = {
  crypto: crypto as unknown as StaticCheck,
};

export const isStaticCheckKind = (kind: string): kind is StaticCheckKind =>
  (STATIC_CHECK_KINDS as readonly string[]).includes(kind);

/** The checks a repository that has chosen nothing runs. */
export const DEFAULT_STATIC_CHECKS: readonly StaticCheckKind[] = STATIC_CHECK_KINDS.filter(
  (kind) => STATIC_CHECK_INFO[kind].onByDefault,
);

/**
 * The checks that run for a repository: what it chose, or the defaults when
 * it chose nothing (`static_checks` null). Only kinds this build has.
 */
export const enabledStaticChecks = (chosen: readonly string[] | null): StaticCheckKind[] =>
  chosen === null
    ? [...DEFAULT_STATIC_CHECKS]
    : STATIC_CHECK_KINDS.filter((kind) => chosen.includes(kind));

/**
 * A check's options for a repository: what is stored for its kind laid over
 * its defaults. Stored options its Schema no longer takes (a value retired
 * since they were saved) are the defaults, never a failed run.
 */
export const staticCheckOptionsOf = (
  kind: StaticCheckKind,
  stored: Readonly<Record<string, unknown>>,
): unknown => {
  const check = STATIC_CHECKS[kind];
  const raw = stored[kind];
  if (check.options === undefined || raw === undefined || raw === null) return check.defaults;
  const decoded = Schema.decodeOption(check.options)(raw);
  return decoded._tag === "Some"
    ? { ...(check.defaults as object), ...(decoded.value as object) }
    : check.defaults;
};

/** Whether a check takes these options. What the settings endpoint asks before it stores them. */
export const acceptsStaticCheckOptions = (kind: StaticCheckKind, value: unknown): boolean => {
  const check = STATIC_CHECKS[kind];
  return (
    check.options !== undefined && Schema.decodeUnknownOption(check.options)(value)._tag === "Some"
  );
};
