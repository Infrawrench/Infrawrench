// Form and session rules shared by the desktop, browser and Ship UI.
import type { CreateFieldConfig } from "@infrawrench/plugin-base";
import type {
  AgentSession,
  AgentSettings,
  AgentSurface,
  AgentTool,
  AgentVmAccount,
} from "./types.js";
import { AGENT_SETUP_FAILED_LOG_PREFIX } from "./launch-command.js";

export function gitRepoCloneUrl(option: { fullName: string }): string {
  return `https://github.com/${option.fullName}.git`;
}

export function accountKey(account: AgentVmAccount): string {
  return `${account.accountId}:${account.pluginId}:${account.resourceTypeId}`;
}

export function sortAccounts(accounts: AgentVmAccount[]): AgentVmAccount[] {
  return [...accounts].sort((a, b) =>
    accountLabel(a).localeCompare(accountLabel(b), undefined, { sensitivity: "base" }),
  );
}

export function accountLabel(account: AgentVmAccount): string {
  return `${account.accountName} (${account.pluginName})`;
}

export function sessionHasVm(session: AgentSession): boolean {
  return Boolean(session.vmResourceId);
}

export function sessionIsSettingUp(session: AgentSession): boolean {
  return (
    session.status === "pending" ||
    session.status === "provisioning" ||
    session.status === "setting-up"
  );
}

export function sessionSetupFailed(session: AgentSession): boolean {
  if (session.status !== "setting-up") return false;
  const lastLog = session.logs[session.logs.length - 1];
  return Boolean(lastLog?.startsWith(AGENT_SETUP_FAILED_LOG_PREFIX));
}

export function providerMark(pluginName: string | undefined): string {
  if (!pluginName) return "--";
  return pluginName
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2);
}

export function toolLabel(tool: AgentTool): string {
  return tool === "claude-code" ? "Claude Code" : "Codex";
}

export function fieldLabel(account: AgentVmAccount | undefined, key: string): string {
  return (
    account?.defaultFieldLabels?.[key] ??
    account?.createFields?.find((field) => field.key === key)?.label ??
    humanizeFieldKey(key)
  );
}

export function defaultFieldConfig(
  account: AgentVmAccount | undefined,
  key: string,
  value: string,
): CreateFieldConfig {
  const createField = account?.createFields?.find((field) => field.key === key);
  if (createField) {
    const { showWhen: _showWhen, ...field } = createField;
    return {
      ...field,
      label: account?.defaultFieldLabels?.[key] ?? createField.label,
      required: false,
    };
  }
  const label = account?.defaultFieldLabels?.[key] ?? humanizeFieldKey(key);
  if (/disk.*gb/i.test(key)) {
    return {
      key,
      label,
      kind: "disk-slider",
      required: false,
      minGb: 10,
      maxGb: 2000,
      stepGb: 10,
      defaultGb: Number(value) || 40,
    };
  }
  if (/gb$/i.test(key) || /^\d+$/.test(value)) {
    return {
      key,
      label,
      kind: "number",
      required: false,
      minValue: 0,
      stepValue: 1,
    };
  }
  return {
    key,
    label,
    kind: "text",
    required: false,
    placeholder: label,
  };
}

function humanizeFieldKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\bgb\b/gi, "GB")
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function formatFieldSummary(label: string, key: string, value: string): string {
  if (!value) return label;
  const displayValue = /disk.*gb/i.test(key) ? `${value}GB` : value;
  return `${label}: ${displayValue}`;
}

/**
 * Bring saved settings up to date with the matching account's current
 * defaults: providers gain new default fields over time (e.g. DigitalOcean's
 * region), and a settings row saved before that addition would otherwise
 * never show the new field. Keys the account no longer declares are dropped.
 * Returns null when the saved account doesn't exist anymore.
 */
export function reconcileSettings(
  saved: AgentSettings | null,
  accounts: AgentVmAccount[],
): AgentSettings | null {
  if (!saved) return null;
  const account = accounts.find(
    (a) =>
      a.accountId === saved.accountId &&
      a.pluginId === saved.pluginId &&
      a.resourceTypeId === saved.resourceTypeId,
  );
  if (!account) return null;
  const fields: Record<string, string> = {};
  for (const [key, defaultValue] of Object.entries(account.defaultFields)) {
    fields[key] = saved.fields[key] ?? defaultValue;
  }
  return { ...saved, fields };
}

export function defaultSettings(
  account: AgentVmAccount | undefined,
  tool: AgentTool = "codex",
  surface: AgentSurface = "terminal",
) {
  if (!account) return null;
  return {
    accountId: account.accountId,
    pluginId: account.pluginId,
    resourceTypeId: account.resourceTypeId,
    tool,
    surface,
    fields: { ...account.defaultFields },
  };
}

export function toolCommandLabel(tool: AgentTool): string {
  return tool === "claude-code" ? "claude" : "codex";
}

export function workspaceNameFromRepo(repo: string): string {
  const trimmed = repo.trim().replace(/[\\/]+$/g, "");
  if (!trimmed) return "project";
  const last = trimmed.split(/[\\/]/).pop() ?? "project";
  return last.replace(/\.git$/i, "") || "project";
}
