/**
 * The rules of protected branches and commit statuses that need no database.
 * They live in server-core (`git/branch-rules.ts`) because the app's CI reads
 * them too, to mark a draft ready once its checks pass.
 */
export * from "@infrawrench/server-core/git/branch-rules";
