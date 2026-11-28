/**
 * The orders and filters a list of repositories takes. Plain constants with
 * no schema around them, so the UI's search validation (which is in its first
 * download) reads them without bringing Effect's `Schema` in with it.
 * `schemas/repository.ts` builds the query schemas from these.
 */
export const REPOSITORY_SORTS = ["pushed", "name", "stars", "created"] as const;

export const REPOSITORY_LIST_TYPES = ["all", "sources", "forks", "archived", "private"] as const;
