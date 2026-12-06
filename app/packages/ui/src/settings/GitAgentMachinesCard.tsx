import { useCallback, useEffect, useState } from "react";
import { useGT } from "gt-react";
import { GIT_AGENT_MACHINE_LIMITS, type GitAgentMachineSettings } from "@infrawrench/client-core";
import { useDataString } from "../i18n/data-strings.js";
import {
  agentMachineForm,
  agentMachineInput,
  sameAgentMachineForm,
  type AgentMachineForm,
  type AgentMachineFormProblem,
} from "./git-agent-machines.js";
import { useSettingsHost } from "./host.js";
import { CARD, INPUT, LABEL, PRIMARY_BUTTON } from "./styles.js";

/** lucide: external-link. */
function ExternalGlyph() {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

/** lucide: refresh-cw. */
function RefreshGlyph() {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

function dollars(cents: number): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

/**
 * Settings > Git: agent machines. Which of the organisation's connections
 * the agent behind a branch page runs on, with which model and within what
 * limits. The connections that can host one, and every name shown for them
 * (what the provider calls it, its models, its link), come from the API:
 * the plugins say who can, so nothing here names a provider.
 */
export function GitAgentMachinesCard({ canAdmin }: { canAdmin: boolean }) {
  const gt = useGT();
  const dataString = useDataString();
  const { orgId, api, openExternal } = useSettingsHost();
  const path = `/api/org/${orgId}/git/agent-machines`;
  const [state, setState] = useState<{
    settings: GitAgentMachineSettings;
    /** The form as the server's settings fill it: what Save has to differ from. */
    baseline: AgentMachineForm;
    form: AgentMachineForm;
  } | null>(null);
  /** Why the last read failed, as the transport said it. Empty: it gave no reason. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The field Save stopped at, before anything was sent. */
  const [problem, setProblem] = useState<AgentMachineFormProblem | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // A refresh of the running count replaces the form only when nothing in it
  // has been edited; a save always does.
  const show = useCallback((settings: GitAgentMachineSettings, replaceForm: boolean) => {
    const baseline = agentMachineForm(settings);
    setState((current) => ({
      settings,
      baseline,
      form:
        replaceForm || !current || sameAgentMachineForm(current.form, current.baseline)
          ? baseline
          : current.form,
    }));
  }, []);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      show(await api.get<GitAgentMachineSettings>(path), false);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "");
    } finally {
      setRefreshing(false);
    }
  }, [api, path, show]);

  useEffect(() => {
    void load();
  }, [load]);

  function edit(patch: Partial<AgentMachineForm>) {
    setState((current) =>
      current ? { ...current, form: { ...current.form, ...patch } } : current,
    );
    setError(null);
    setProblem(null);
    setSaved(false);
  }

  const settings = state?.settings;
  const form = state?.form;
  const host = settings?.hosts.find((candidate) => candidate.accountId === form?.accountId);

  async function save() {
    if (!form) return;
    const built = agentMachineInput(form, host);
    if ("problem" in built) {
      setProblem(built.problem);
      setError(
        built.problem === "machines"
          ? gt("Machines at once is a whole number from 1 to {max}", {
              max: GIT_AGENT_MACHINE_LIMITS.maxMachines,
            })
          : gt("A spend limit is an amount from {min} to {max}", {
              min: dollars(GIT_AGENT_MACHINE_LIMITS.minCostCents),
              max: dollars(GIT_AGENT_MACHINE_LIMITS.maxCostCents),
            }),
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      show(await api.put<GitAgentMachineSettings>(path, built.input), true);
      setSaved(true);
    } catch (e) {
      // The server's refusal is a sentence (the connection cannot host a
      // machine, machines turned on without one, a limit out of range).
      setError(e instanceof Error ? e.message : gt("Failed to save agent machine settings"));
    } finally {
      setSaving(false);
    }
  }

  const loadFailure =
    loadError === null ? null : loadError || gt("Failed to load agent machine settings");

  const heading = (
    <h2 id="git-agent-machines-heading" className="text-sm font-semibold text-on-surface-secondary">
      {gt("Agent machines")}
    </h2>
  );

  if (!state || !settings || !form) {
    return (
      <section className={CARD} aria-labelledby="git-agent-machines-heading">
        <div className="mb-3">{heading}</div>
        {loadFailure !== null ? (
          <p className="text-sm text-danger">{loadFailure}</p>
        ) : (
          <p className="text-sm text-on-surface-faint">{gt("Loading…")}</p>
        )}
      </section>
    );
  }

  const dirty = !sameAgentMachineForm(form, state.baseline);
  const locked = !canAdmin || saving;
  // A model saved through the API that the provider's list does not name
  // stays selectable, so opening the form does not change it.
  const listed = host?.models ?? [];
  const unlistedModel =
    form.model !== null && !listed.some((model) => model.id === form.model) ? form.model : null;

  return (
    <section className={CARD} aria-labelledby="git-agent-machines-heading">
      <div className="mb-3 flex items-center justify-between gap-3">
        {heading}
        <div className="flex items-center gap-2 text-xs text-on-surface-muted">
          <span className="tabular-nums">
            {gt("Running now: {count}", { count: settings.running })}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            disabled={refreshing}
            aria-label={gt("Refresh")}
            title={gt("Refresh")}
            className="rounded p-1 hover:bg-surface-overlay hover:text-on-surface disabled:opacity-50"
          >
            <RefreshGlyph />
          </button>
        </div>
      </div>

      {loadFailure !== null && <p className="mb-3 text-xs text-danger">{loadFailure}</p>}

      {settings.hosts.length === 0 ? (
        <p className="text-sm text-on-surface-muted">
          {gt("No connected account can host an agent machine.")}
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (canAdmin && dirty && !saving) void save();
          }}
        >
          <div className="mb-4 flex items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={form.enabled}
              aria-labelledby="git-agent-machines-enabled"
              disabled={locked}
              onClick={() => edit({ enabled: !form.enabled })}
              className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                form.enabled ? "bg-accent" : "bg-surface-sunken border border-border-strong"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                  form.enabled ? "translate-x-4 bg-on-accent" : "translate-x-1 bg-on-surface-muted"
                }`}
              />
            </button>
            <span id="git-agent-machines-enabled" className="text-sm text-on-surface-secondary">
              {gt("Run agents on machines")}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="git-agent-machines-connection" className={LABEL}>
                {gt("Connection")}
              </label>
              <select
                id="git-agent-machines-connection"
                value={form.accountId ?? ""}
                disabled={locked}
                onChange={(e) => {
                  const next = settings.hosts.find((h) => h.accountId === e.target.value);
                  edit({
                    accountId: next?.accountId ?? null,
                    // Another provider's model means nothing on this one.
                    model:
                      form.model !== null && next?.models.some((m) => m.id === form.model)
                        ? form.model
                        : null,
                  });
                }}
                className={`${INPUT} disabled:opacity-60`}
              >
                {form.accountId === null && <option value="">{gt("Choose a connection")}</option>}
                {settings.hosts.map((candidate) => (
                  <option key={candidate.accountId} value={candidate.accountId}>
                    {`${candidate.name} (${dataString(candidate.label)})`}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="git-agent-machines-model" className={LABEL}>
                {gt("Model")}
              </label>
              <select
                id="git-agent-machines-model"
                value={form.model ?? ""}
                disabled={locked || !host}
                onChange={(e) => edit({ model: e.target.value === "" ? null : e.target.value })}
                className={`${INPUT} disabled:opacity-60`}
              >
                <option value="">{gt("Default")}</option>
                {listed.map((model) => (
                  <option key={model.id} value={model.id}>
                    {dataString(model.label)}
                  </option>
                ))}
                {unlistedModel !== null && <option value={unlistedModel}>{unlistedModel}</option>}
              </select>
            </div>
            <div>
              <label htmlFor="git-agent-machines-count" className={LABEL}>
                {gt("Machines at once (1 to {max})", { max: GIT_AGENT_MACHINE_LIMITS.maxMachines })}
              </label>
              <input
                id="git-agent-machines-count"
                // Text, not `number`: a number field reports half-typed text
                // as empty, and here empty and wrong are different answers.
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={form.machines}
                aria-invalid={problem === "machines"}
                disabled={locked}
                onChange={(e) => edit({ machines: e.target.value })}
                className={`${INPUT} disabled:opacity-60`}
              />
            </div>
            {host?.spendLimit && (
              <div>
                <label htmlFor="git-agent-machines-spend" className={LABEL}>
                  {gt("Spend limit per machine (USD)")}
                </label>
                <input
                  id="git-agent-machines-spend"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={form.spend}
                  aria-invalid={problem === "spend"}
                  placeholder={gt("No limit")}
                  disabled={locked}
                  onChange={(e) => edit({ spend: e.target.value })}
                  className={`${INPUT} disabled:opacity-60`}
                />
              </div>
            )}
          </div>

          {error && <p className="mt-3 text-xs text-danger">{error}</p>}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            {host?.helpLink ? (
              <button
                type="button"
                onClick={() => {
                  if (host.helpLink) openExternal(host.helpLink.url);
                }}
                className="inline-flex items-center gap-1.5 text-xs text-on-surface-muted hover:text-on-surface hover:underline"
              >
                {dataString(host.helpLink.label)}
                <ExternalGlyph />
              </button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-3">
              {saved && !dirty && (
                <span className="text-xs text-on-surface-muted">{gt("Saved")}</span>
              )}
              <button type="submit" disabled={locked || !dirty} className={PRIMARY_BUTTON}>
                {saving ? gt("Saving…") : gt("Save")}
              </button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
