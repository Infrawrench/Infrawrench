/**
 * Push hooks: checks the forge runs on the files a push changes, before any
 * ref moves, as a pre-commit hook runs before a commit is made. A failing
 * rule in `block` mode refuses the ref; in `warn` mode it only prints.
 *
 * A rule names what it runs (`uses`) and which paths it runs on. What it can
 * run is a built-in check (`HOOK_CHECKS`) or a tool the repository adds: a
 * WASI module, from the CI runners' builtins or from an address with its
 * digest. Rules that run the same thing share one execution over the union
 * of their files. The worker's `src/hooks/` is the design.
 */
import { Schema } from "effect";
import { IsoDateTime } from "./common";
import { UserRef } from "./people";

export const HOOK_LIMITS = {
  /** Rules one repository may have. */
  maxRules: 50,
  /** Tools one repository may add. */
  maxTools: 10,
  /** Path patterns (and exclude patterns) one rule may have. */
  maxPatterns: 50,
  maxPatternLength: 200,
  maxNameLength: 80,
  /** Arguments a tool is run with, before the files. */
  maxArgs: 32,
  maxArgLength: 200,
  maxUrlLength: 500,
} as const;

/**
 * The checks the forge has built in. Each has a module in the worker's
 * `src/hooks/checks/`; one here without a module does not compile there.
 */
export const HOOK_CHECKS = ["prettier", "typescript", "gofmt", "conflict-markers", "json"] as const;
export type HookCheck = (typeof HOOK_CHECKS)[number];

/** How a check runs: a wasm module or JavaScript in an isolate of its own, or in the push itself. */
export const HookRuntime = Schema.Literals(["wasm", "javascript", "native"]).annotate({
  identifier: "HookRuntime",
});
export type HookRuntime = typeof HookRuntime.Type;

export interface HookCheckInfo {
  readonly label: string;
  readonly description: string;
  readonly runtime: HookRuntime;
  /** Where its rule points when it is added from the list. */
  readonly defaultPaths: readonly string[];
}

/** Each built-in check as the settings page lists it. */
export const HOOK_CHECK_INFO: Readonly<Record<HookCheck, HookCheckInfo>> = {
  prettier: {
    label: "Prettier",
    description:
      "Files Prettier would format differently, with the repository's .prettierrc and .prettierignore",
    runtime: "javascript",
    defaultPaths: [
      "**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,json,css,scss,less,md,mdx,yaml,yml,html,vue,graphql}",
    ],
  },
  typescript: {
    label: "TypeScript",
    description:
      "Syntax errors in TypeScript and JavaScript files (tsc-rs, the CI builtin). Types are CI's: they need the project's dependencies",
    runtime: "wasm",
    defaultPaths: ["**/*.{ts,tsx,mts,cts}"],
  },
  gofmt: {
    label: "gofmt",
    description: "Go files gofmt would change, and Go files that do not parse (the CI builtin)",
    runtime: "wasm",
    defaultPaths: ["**/*.go"],
  },
  "conflict-markers": {
    label: "Conflict markers",
    description: "Lines left from a merge conflict (<<<<<<<, =======, >>>>>>>)",
    runtime: "native",
    defaultPaths: ["**"],
  },
  json: {
    label: "JSON",
    description: "JSON files that do not parse",
    runtime: "native",
    defaultPaths: ["**/*.json"],
  },
};

/** What a rule runs, as `uses` names it: a built-in check's id, or `tool:<id>` for one the repository added. */
export const HOOK_TOOL_PREFIX = "tool:";
export const hookToolUses = (toolId: string): string => `${HOOK_TOOL_PREFIX}${toolId}`;

export const HookMode = Schema.Literals(["block", "warn"]).annotate({
  identifier: "HookMode",
  description: "`block`: a failure refuses the push's ref. `warn`: a failure is only printed.",
});
export type HookMode = typeof HookMode.Type;

const Name = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(HOOK_LIMITS.maxNameLength),
);

const Patterns = Schema.Array(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(HOOK_LIMITS.maxPatternLength)),
).check(Schema.isMaxLength(HOOK_LIMITS.maxPatterns));

export const HookRule = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Name).annotate({ description: "What the push's output calls it." }),
  uses: Schema.String.annotate({
    description: "A built-in check (`prettier`, `gofmt`, ...) or `tool:<id>`.",
  }),
  paths: Patterns.annotate({
    description:
      "The files it runs on, as gitignore-style patterns: `*` within a path segment, `**` across them, `{a,b}` either. A pattern with no `/` matches a file's name in any directory.",
  }),
  exclude: Patterns.annotate({ description: "Files left out of what `paths` matches." }),
  mode: HookMode,
  enabled: Schema.Boolean,
}).annotate({ identifier: "HookRule" });
export type HookRule = typeof HookRule.Type;

export const HookToolAbi = Schema.Literals(["wasi", "wasix"]).annotate({
  identifier: "HookToolAbi",
  description:
    "`wasi`: WASI preview 1 (`wasm32-wasip1`). `wasix`: a WASIX module that needs nothing past preview 1 (no threads, sockets or processes, which an isolate does not have).",
});
export type HookToolAbi = typeof HookToolAbi.Type;

const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).annotate({
  description: "Lowercase hex SHA-256 of the module.",
});

export const HookToolSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("builtin"),
    name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/)).annotate({
      description: "A CI runner builtin (`builtin:<name>`), one whose ABI is `wasi` or `wasix`.",
    }),
    version: Schema.String.check(Schema.isPattern(/^\d+(\.\d+){0,3}$/)).annotate({
      description: "`1`, `1.27` or `1.27.3`: the newest published version that matches.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("url"),
    url: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HOOK_LIMITS.maxUrlLength),
    ).annotate({
      description:
        "A public `https` address of the `.wasm` file. Fetched once when it is saved, checked against `sha256` and kept; a push never fetches it.",
    }),
    sha256: Sha256,
  }),
]).annotate({ identifier: "HookToolSource" });
export type HookToolSource = typeof HookToolSource.Type;

const Args = Schema.Array(Schema.String.check(Schema.isMaxLength(HOOK_LIMITS.maxArgLength))).check(
  Schema.isMaxLength(HOOK_LIMITS.maxArgs),
);

export const HookTool = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/)).annotate({
    description: "What a rule's `uses` names it by (`tool:<id>`).",
  }),
  name: Name,
  source: HookToolSource,
  abi: HookToolAbi,
  args: Args.annotate({
    description:
      "Arguments before the files. The files are the last arguments, as paths under the working directory, which is the repository's root (`/work`). Exit status 0 passes; lines of output that start with `path:line:` are shown against that file.",
  }),
}).annotate({ identifier: "HookTool" });
export type HookTool = typeof HookTool.Type;

export const HookCheckView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.String,
  runtime: HookRuntime,
  defaultPaths: Schema.Array(Schema.String),
  available: Schema.Boolean,
  unavailableReason: Schema.NullOr(Schema.String).annotate({
    description:
      "Why a rule using it is skipped on this server (its module is not published, say).",
  }),
  version: Schema.NullOr(Schema.String).annotate({
    description: "The version a push runs now, when the check comes in versions.",
  }),
}).annotate({ identifier: "HookCheckView" });
export type HookCheckView = typeof HookCheckView.Type;

export const HookSettings = Schema.Struct({
  checks: Schema.Array(HookCheckView).annotate({ description: "Every built-in check." }),
  tools: Schema.Array(HookTool),
  rules: Schema.Array(HookRule).annotate({ description: "In the order they report." }),
  updatedAt: Schema.NullOr(IsoDateTime),
  updatedBy: Schema.NullOr(UserRef),
}).annotate({ identifier: "HookSettings" });
export type HookSettings = typeof HookSettings.Type;

export const HookRuleInput = Schema.Struct({
  id: Schema.optionalKey(
    Schema.String.annotate({ description: "A rule's id, to keep it. Left out, a new rule." }),
  ),
  name: Schema.optionalKey(Schema.NullOr(Name)),
  uses: Schema.String,
  paths: Patterns.check(Schema.isMinLength(1)),
  exclude: Schema.optionalKey(Patterns),
  mode: Schema.optionalKey(HookMode.annotate({ description: "Default `block`." })),
  enabled: Schema.optionalKey(Schema.Boolean.annotate({ description: "Default true." })),
}).annotate({ identifier: "HookRuleInput" });
export type HookRuleInput = typeof HookRuleInput.Type;

export const HookSettingsUpdate = Schema.Struct({
  tools: Schema.Array(HookTool).check(Schema.isMaxLength(HOOK_LIMITS.maxTools)),
  rules: Schema.Array(HookRuleInput).check(Schema.isMaxLength(HOOK_LIMITS.maxRules)),
}).annotate({ identifier: "HookSettingsUpdate" });
export type HookSettingsUpdate = typeof HookSettingsUpdate.Type;
