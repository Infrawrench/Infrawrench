import {
  GIT_AGENT_MACHINE_LIMITS,
  type GitAgentMachineHost,
  type GitAgentMachineSettings,
  type GitAgentMachineSettingsInput,
} from "@infrawrench/client-core";

/**
 * The Agent machines card's form, as it is typed: the two numbers stay text
 * until Save, so an empty or half-typed field does not snap back.
 */
export interface AgentMachineForm {
  enabled: boolean;
  accountId: string | null;
  model: string | null;
  /** The most machines at once. */
  machines: string;
  /** A machine's spend limit in dollars. Empty is no limit. */
  spend: string;
}

/** Cents as the dollars a person types: `2500` is `25`, `2550` is `25.50`. */
export function centsAsDollars(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** The form that shows these settings. A connection that can no longer host a machine reads as none. */
export function agentMachineForm(settings: GitAgentMachineSettings): AgentMachineForm {
  const hosted = settings.hosts.some((host) => host.accountId === settings.accountId);
  return {
    enabled: settings.enabled,
    accountId: hosted ? settings.accountId : null,
    model: settings.model,
    machines: String(settings.maxMachines),
    spend: settings.maxCostCents === null ? "" : centsAsDollars(settings.maxCostCents),
  };
}

export function sameAgentMachineForm(a: AgentMachineForm, b: AgentMachineForm): boolean {
  return (
    a.enabled === b.enabled &&
    a.accountId === b.accountId &&
    a.model === b.model &&
    a.machines.trim() === b.machines.trim() &&
    a.spend.trim() === b.spend.trim()
  );
}

/** The most machines at once, or null when the text is not a whole number the server takes. */
export function parseMachineCount(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const count = Number(trimmed);
  return count >= 1 && count <= GIT_AGENT_MACHINE_LIMITS.maxMachines ? count : null;
}

/**
 * A spend limit typed in dollars, as cents. Empty is no limit (null);
 * `"invalid"` is text that is not an amount, has a fraction of a cent, or is
 * outside what the server takes.
 */
export function parseSpendLimitCents(text: string): number | null | "invalid" {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return "invalid";
  const cents = Math.round(Number(trimmed) * 100);
  return cents >= GIT_AGENT_MACHINE_LIMITS.minCostCents &&
    cents <= GIT_AGENT_MACHINE_LIMITS.maxCostCents
    ? cents
    : "invalid";
}

export type AgentMachineFormProblem = "machines" | "spend";

/**
 * What Save sends, or which field stops it. A connection whose provider
 * holds no spend limit sends none, whatever the hidden field still holds.
 */
export function agentMachineInput(
  form: AgentMachineForm,
  host: GitAgentMachineHost | undefined,
): { input: GitAgentMachineSettingsInput } | { problem: AgentMachineFormProblem } {
  const maxMachines = parseMachineCount(form.machines);
  if (maxMachines === null) return { problem: "machines" };
  const maxCostCents = host?.spendLimit ? parseSpendLimitCents(form.spend) : null;
  if (maxCostCents === "invalid") return { problem: "spend" };
  return {
    input: {
      enabled: form.enabled,
      accountId: form.accountId,
      model: form.model,
      maxMachines,
      maxCostCents,
    },
  };
}
