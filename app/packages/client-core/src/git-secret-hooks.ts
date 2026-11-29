/**
 * What `infrawrench git secret install` writes into a repository: the Git
 * configuration of the `iwsecret` filter, diff and merge driver, and a
 * marked block in the `pre-push` hook that uploads what the push's commits
 * name (client-core `git-secret-files.ts` has the formats). Pure text in and
 * text out; the CLI does the I/O. The block is recognised by its markers,
 * so installing again updates it, and a hook someone else wrote keeps its
 * text with the block after it, as the `infraenv` hooks do.
 */

export const GIT_SECRET_HOOK = "pre-push";
export const GIT_SECRET_HOOK_BEGIN = "# >>> infrawrench git secret >>>";
export const GIT_SECRET_HOOK_END = "# <<< infrawrench git secret <<<";

/** `value` as one single-quoted sh word. */
const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The local Git configuration the filter needs, as `git config` pairs.
 * `command` is how the CLI is started (`infrawrench`, or a path).
 */
export function gitSecretConfig(command: string): ReadonlyArray<readonly [string, string]> {
  return [
    // The long-running filter: one process for a whole checkout.
    ["filter.iwsecret.process", `${command} git secret filter-process`],
    // A checkout never fails for lack of access: the pointer stays instead.
    ["filter.iwsecret.required", "false"],
    ["diff.iwsecret.textconv", `${command} git secret textconv`],
    ["diff.iwsecret.cachetextconv", "false"],
    ["merge.iwsecret.name", "Infrawrench secret files"],
    ["merge.iwsecret.driver", `${command} git secret merge %O %A %B %P`],
  ];
}

/** The `pre-push` block: hands the hook's arguments and its stdin (the refs) to the CLI. */
export function gitSecretHookBlock(command: string): string {
  const words = command.split(" ").map(quote).join(" ");
  return [
    GIT_SECRET_HOOK_BEGIN,
    "# Uploads the secret files' contents this push's commits name. Managed by",
    "# `infrawrench git secret install`; edits inside the markers are replaced.",
    `${words} git secret pre-push "$@" || exit $?`,
    GIT_SECRET_HOOK_END,
  ].join("\n");
}

function blockRange(text: string): [number, number] | null {
  const start = text.indexOf(GIT_SECRET_HOOK_BEGIN);
  if (start < 0) return null;
  const end = text.indexOf(GIT_SECRET_HOOK_END, start);
  if (end < 0) return null;
  let stop = end + GIT_SECRET_HOOK_END.length;
  if (text[stop] === "\n") stop++;
  return [start, stop];
}

export type GitSecretHookWrite = "created" | "updated" | "appended" | "unchanged";

/** The hook file with the block in it: created, put in place of the old block, or added after a foreign hook. */
export function withGitSecretHook(
  text: string | null,
  block: string,
): { readonly text: string; readonly change: GitSecretHookWrite } {
  if (text === null || text.trim() === "")
    return { text: `#!/bin/sh\n${block}\n`, change: "created" };
  const range = blockRange(text);
  if (range) {
    const next = `${text.slice(0, range[0])}${block}\n${text.slice(range[1])}`;
    return { text: next, change: next === text ? "unchanged" : "updated" };
  }
  const separator = text.endsWith("\n") ? "\n" : "\n\n";
  return { text: `${text}${separator}${block}\n`, change: "appended" };
}
