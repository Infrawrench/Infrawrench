/**
 * Builds the compact, structured Memory Context Block appended to OpenCode's
 * `system` prompt on every turn by `AgentContainerDO`.
 */

export type MemoryScope = "agent" | "end_user" | "org";
export type ScopeAccess = "read_write" | "read_only" | "disabled";

export interface MemoryPromptPolicy {
  readonly enabled: boolean;
  readonly agentAccess: ScopeAccess;
  readonly endUserAccess: ScopeAccess;
  readonly orgAccess: ScopeAccess;
  readonly maxPinnedTokens: number;
}

export interface PinnedMemoryEntry {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly namespace: string;
  readonly key: string | null;
  readonly content: string;
  readonly locked: boolean;
}

export interface MemoryIndexEntry {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly namespace: string;
  readonly key: string | null;
  readonly tags: ReadonlyArray<string>;
}

/** Rough token estimate (~4 chars per token) for bounding pinned injection. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function formatAccess(access: ScopeAccess): string {
  switch (access) {
    case "read_write":
      return "read/write";
    case "read_only":
      return "read-only";
    case "disabled":
      return "disabled";
  }
}

export function buildMemorySystemPromptBlock(params: {
  readonly policy: MemoryPromptPolicy;
  readonly pinned: ReadonlyArray<PinnedMemoryEntry>;
  readonly keyIndex: ReadonlyArray<MemoryIndexEntry>;
}): string {
  if (!params.policy.enabled) return "";

  const activeScopes: string[] = [];
  if (params.policy.agentAccess !== "disabled") {
    activeScopes.push(`agent: ${formatAccess(params.policy.agentAccess)}`);
  }
  if (params.policy.endUserAccess !== "disabled") {
    activeScopes.push(`end_user: ${formatAccess(params.policy.endUserAccess)}`);
  }
  if (params.policy.orgAccess !== "disabled") {
    activeScopes.push(`org: ${formatAccess(params.policy.orgAccess)}`);
  }
  if (activeScopes.length === 0) return "";

  const lines: string[] = [
    "## Waitbox Centralized Memories",
    `Active scopes: ${activeScopes.join(", ")}.`,
    "Use MCP tools (`memory_get`, `memory_search`, `memory_list`, `memory_add`, `memory_edit`, `memory_append`, `memory_delete`) to recall or persist durable facts across sessions. Never write credentials or runtime secrets to memory.",
  ];

  if (params.pinned.length > 0) {
    lines.push("", "### Pinned Memories");
    let usedTokens = 0;
    const budget = Math.max(100, params.policy.maxPinnedTokens);
    for (const mem of params.pinned) {
      const label = mem.key ? `${mem.namespace}/${mem.key}` : mem.id;
      const entry = `- [${mem.scope}] ${label}${mem.locked ? " (locked)" : ""}: ${mem.content}`;
      const cost = estimateTokens(entry);
      if (usedTokens + cost > budget) break;
      usedTokens += cost;
      lines.push(entry);
    }
  }

  if (params.keyIndex.length > 0) {
    const items = params.keyIndex.slice(0, 25).map((item) => {
      const label = item.key ? `${item.namespace}/${item.key}` : item.id;
      return `${item.scope}:${label}`;
    });
    lines.push("", `### Memory Index (${items.length})`, items.join(", "));
  }

  return lines.join("\n");
}
