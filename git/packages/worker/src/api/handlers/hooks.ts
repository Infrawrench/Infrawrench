/**
 * Push hooks (Settings > Hooks): one document of rules and tools per
 * repository. Running them is the push's (`hooks/push.ts`); here they are
 * checked and kept.
 *
 * A tool from an address is fetched here, once, when it is saved: a public
 * `https` address only (the image proxy's `blockedHost`), no redirect
 * followed, no credential sent, at most `MAX_MODULE_BYTES`, and kept only
 * when its SHA-256 is the one entered. A push reads the kept copy and never
 * fetches anything.
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  GitApi,
  HOOK_CHECK_INFO,
  HOOK_CHECKS,
  HOOK_TOOL_PREFIX,
  type HookCheckView,
  type HookRule,
  type HookRuleInput,
  type HookSettings,
  type HookTool,
  unprocessable,
} from "@infrawrench/git-contract";
import type { Env } from "../../env";
import { siteOrigin } from "../../env";
import { BUILT_IN_CHECKS, type HookEnv } from "../../hooks/checks";
import { RUNNABLE_BUILTIN_ABIS } from "../../hooks/checks/tool";
import { pathPatternProblem } from "../../hooks/patterns";
import { type HooksRow, getHooks, saveHooks } from "../../hooks/store";
import { MAX_MODULE_BYTES, resolveBuiltin, sha256Hex, urlModuleKey } from "../../hooks/sources";
import { blockedHost } from "../../images/proxy";
import { type RepoCx, repoOp } from "../context";
import { iso, peopleById } from "../views/repositories";

export const hookEnv = (env: Env): HookEnv => ({
  loader: env.LOADER,
  ciTools: env.CI_TOOLS,
  objects: env.OBJECTS,
});

const checkViews = (env: Env): Promise<HookCheckView[]> =>
  Promise.all(
    HOOK_CHECKS.map(async (id): Promise<HookCheckView> => {
      const info = HOOK_CHECK_INFO[id];
      const availability = await BUILT_IN_CHECKS[id]
        .available(hookEnv(env))
        .catch(() => ({ available: false as const, reason: "its module could not be looked up" }));
      return {
        id,
        label: info.label,
        description: info.description,
        runtime: info.runtime,
        defaultPaths: [...info.defaultPaths],
        available: availability.available,
        unavailableReason: availability.available ? null : availability.reason,
        version: availability.available ? availability.version : null,
      };
    }),
  );

const view = async (env: Env, row: HooksRow | null): Promise<HookSettings> => {
  const person = await peopleById([row?.updatedByUserId]);
  return {
    checks: await checkViews(env),
    tools: (row?.tools ?? []) as HookTool[],
    rules: (row?.rules ?? []) as HookRule[],
    updatedAt: row ? iso(row.updatedAt) : null,
    updatedBy: person(row?.updatedByUserId),
  };
};

const tidyPatterns = (patterns: readonly string[], what: string): string[] => {
  const tidy = [...new Set(patterns.map((pattern) => pattern.trim()).filter(Boolean))];
  for (const pattern of tidy) {
    const problem = pathPatternProblem(pattern);
    if (problem !== null) throw unprocessable(`${what}: ${problem}: ${pattern}`);
  }
  return tidy;
};

/** A module from an address, kept under its digest: fetched now unless it already is. */
const keepUrlModule = async (cx: RepoCx, tool: HookTool, url: string, sha256: string) => {
  if (await cx.env.OBJECTS.head(urlModuleKey(sha256))) return;
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    throw unprocessable(`${tool.name}: that is not an address`);
  }
  const host = address.hostname.toLowerCase();
  if (
    address.protocol !== "https:" ||
    address.username !== "" ||
    address.password !== "" ||
    blockedHost(host) ||
    host === new URL(siteOrigin(cx.env)).hostname
  ) {
    throw unprocessable(`${tool.name}: the module's address must be a public https:// address`);
  }
  let response: Response;
  try {
    response = await fetch(address.href, {
      redirect: "manual",
      headers: { accept: "application/wasm" },
    });
  } catch {
    throw unprocessable(`${tool.name}: the module could not be fetched`);
  }
  if (response.status >= 300 && response.status < 400) {
    throw unprocessable(
      `${tool.name}: the module's address redirects; enter where it redirects to`,
    );
  }
  if (!response.ok || !response.body) {
    throw unprocessable(`${tool.name}: fetching the module answered ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_MODULE_BYTES) throw unprocessable(`${tool.name}: the module is too large`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_MODULE_BYTES) {
      await reader.cancel();
      throw unprocessable(`${tool.name}: the module is too large`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  if (bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw unprocessable(`${tool.name}: that address does not serve a WebAssembly module`);
  }
  if ((await sha256Hex(bytes)) !== sha256) {
    throw unprocessable(`${tool.name}: the module's SHA-256 is not the one entered`);
  }
  await cx.env.OBJECTS.put(urlModuleKey(sha256), bytes, {
    httpMetadata: { contentType: "application/wasm" },
  });
};

const checkTools = async (cx: RepoCx, tools: readonly HookTool[]): Promise<HookTool[]> => {
  const ids = new Set<string>();
  const out: HookTool[] = [];
  for (const tool of tools) {
    if (ids.has(tool.id)) throw unprocessable(`Two tools are called ${tool.id}`);
    ids.add(tool.id);
    const name = tool.name.trim();
    if (name === "") throw unprocessable(`Name the tool ${tool.id}`);
    if (tool.source.kind === "builtin") {
      const builtin = await resolveBuiltin(cx.env.CI_TOOLS, tool.source.name, tool.source.version);
      if (!builtin) {
        throw unprocessable(
          `${name}: no CI builtin ${tool.source.name}@${tool.source.version} is published here`,
        );
      }
      if (!RUNNABLE_BUILTIN_ABIS.has(builtin.abi)) {
        throw unprocessable(`${name}: the builtin ${tool.source.name} is ${builtin.abi}, not WASI`);
      }
    } else {
      await keepUrlModule(cx, tool, tool.source.url.trim(), tool.source.sha256);
    }
    out.push({ ...tool, name, args: [...tool.args] });
  }
  return out;
};

const checkRules = (
  rules: readonly HookRuleInput[],
  tools: readonly HookTool[],
  current: readonly HookRule[],
): HookRule[] => {
  const known = new Set(current.map((rule) => rule.id));
  const toolIds = new Set(tools.map((tool) => tool.id));
  const ids = new Set<string>();
  return rules.map((input, index) => {
    const builtIn = (HOOK_CHECKS as readonly string[]).includes(input.uses);
    const tool =
      input.uses.startsWith(HOOK_TOOL_PREFIX) &&
      toolIds.has(input.uses.slice(HOOK_TOOL_PREFIX.length));
    if (!builtIn && !tool) {
      throw unprocessable(
        `Rule ${index + 1} uses ${input.uses}, which is not a check or a tool here`,
      );
    }
    const id =
      input.id !== undefined && known.has(input.id) && !ids.has(input.id)
        ? input.id
        : crypto.randomUUID();
    ids.add(id);
    const name = input.name?.trim() || null;
    const paths = tidyPatterns(input.paths, `Rule ${index + 1}'s paths`);
    if (paths.length === 0) throw unprocessable(`Rule ${index + 1} needs a path pattern`);
    return {
      id,
      name,
      uses: input.uses,
      paths,
      exclude: tidyPatterns(input.exclude ?? [], `Rule ${index + 1}'s exclusions`),
      mode: input.mode ?? "block",
      enabled: input.enabled ?? true,
    };
  });
};

export const HooksHandlers = HttpApiBuilder.group(GitApi, "hooks", (handlers) =>
  handlers
    .handle(
      "get",
      repoOp(async (cx) => view(cx.env, await getHooks(cx.repo.repository.id))),
    )
    .handle(
      "update",
      repoOp(async (cx, { payload }) => {
        const repositoryId = cx.repo.repository.id;
        const current = await getHooks(repositoryId);
        const tools = await checkTools(cx, payload.tools);
        const rules = checkRules(payload.rules, tools, (current?.rules ?? []) as HookRule[]);
        const row = await saveHooks(repositoryId, { rules, tools }, cx.userId);
        return view(cx.env, row);
      }),
    ),
);
