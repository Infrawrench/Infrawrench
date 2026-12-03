/**
 * The forge's review points, by kind. The contract's `REVIEWER_KINDS` is the
 * list; a kind there with no module here does not compile.
 *
 * Adding one: a module beside this file, a line below, and the kind and its
 * `REVIEW_POINT_INFO` entry in `@infrawrench/git-contract`.
 */
import { REVIEWER_KINDS, type ReviewerKind } from "@infrawrench/git-contract";
import { Schema } from "effect";
import { crypto } from "./crypto";
import { general } from "./general";
import { intent } from "./intent";
import { security } from "./security";
import { terraform } from "./terraform";
import { tests } from "./tests";
import type { ReviewPoint } from "./types";

export type { PointContext, ReviewPoint } from "./types";

export const REVIEW_POINTS: Readonly<Record<ReviewerKind, ReviewPoint>> = {
  general,
  security,
  tests,
  terraform,
  intent,
  crypto,
};

const each = <K extends keyof ReviewPoint>(
  field: K,
): Readonly<Record<ReviewerKind, ReviewPoint[K]>> =>
  Object.fromEntries(REVIEWER_KINDS.map((kind) => [kind, REVIEW_POINTS[kind][field]])) as Record<
    ReviewerKind,
    ReviewPoint[K]
  >;

/** The model each of the forge's reviewers runs on. */
export const REVIEWER_MODELS = each("model");

/** How hard each reviewer thinks (`output_config.effort`). */
export const REVIEWER_EFFORT = each("effort");

export const isReviewPointKind = (kind: string): kind is ReviewerKind =>
  (REVIEWER_KINDS as readonly string[]).includes(kind);

/**
 * A point's options for a repository: what is stored for its kind
 * (`git_review_settings.review_point_options`) decoded with its Schema and
 * laid over its defaults. Undefined for a point that takes none. Stored
 * options its Schema no longer takes (a value retired since they were saved)
 * are the defaults, never a failed run.
 */
export const reviewPointOptionsOf = (
  kind: ReviewerKind,
  stored: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined => {
  const point = REVIEW_POINTS[kind];
  if (point.options === undefined) return undefined;
  const defaults = point.defaults ?? {};
  const raw = stored[kind];
  if (raw === undefined || raw === null) return defaults;
  const decoded = Schema.decodeOption(point.options)(raw);
  return decoded._tag === "Some" ? { ...defaults, ...(decoded.value as object) } : defaults;
};

/** Every point's options for a repository, by kind, with defaults filled in. Points that take none are left out. */
export const allReviewPointOptions = (
  stored: Readonly<Record<string, unknown>>,
): Record<string, unknown> =>
  Object.fromEntries(
    REVIEWER_KINDS.flatMap((kind) => {
      const options = reviewPointOptionsOf(kind, stored);
      return options === undefined ? [] : [[kind, options]];
    }),
  );

/** Whether a point takes these options. What the settings endpoint asks before it stores them. */
export const acceptsReviewPointOptions = (kind: string, value: unknown): boolean => {
  if (!isReviewPointKind(kind)) return false;
  const point = REVIEW_POINTS[kind];
  return (
    point.options !== undefined &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Schema.decodeOption(point.options)(value)._tag === "Some"
  );
};
