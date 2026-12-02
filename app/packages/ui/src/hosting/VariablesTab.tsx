import { useId, useState } from "react";
import { T, useGT } from "gt-react";
import type {
  HostingDatabase,
  HostingDatabaseKind,
  HostingService,
  HostingVariable,
} from "@infrawrench/client-core";
import type { HostingVariableInputValue } from "./client.js";
import { useProjectScope } from "./context.js";
import { variablesFor } from "./graph.js";
import { Glyph } from "./icons.js";
import {
  Chip,
  ErrorLine,
  GHOST,
  INPUT,
  LABEL,
  PRIMARY,
  SECONDARY,
  SELECT,
  Segmented,
  errorText,
} from "./parts.js";

/** Outputs the usual connection details are published under, per kind, for the reference picker. */
const OUTPUT_SUGGESTIONS: Record<HostingDatabaseKind, readonly string[]> = {
  postgres: ["url", "host", "port", "user", "password", "database"],
  mysql: ["url", "host", "port", "user", "password", "database"],
  redis: ["url", "host", "port", "password"],
  mongodb: ["url"],
  sqlite: ["url", "token"],
  "object-storage": ["bucket", "endpoint", "accessKeyId", "secretAccessKey"],
  queue: ["url"],
};

const VARIABLE_NAME = /^[A-Z_][A-Z0-9_]*$/;

type Kind = HostingVariableInputValue["kind"];

/** Five dots: a secret's value is never sent back, so its length is not shown either. */
const MASK = "••••••••";

function databaseName(databases: readonly HostingDatabase[], id: string): string {
  return databases.find((d) => d.id === id)?.name ?? id;
}

/**
 * The variables a service gets in the open environment: its own and the
 * project-wide ones. Plain values edit in place; secrets are write-only; a
 * reference names a database output and resolves at each release.
 */
export function VariablesTab({ service }: { service: HostingService }) {
  const gt = useGT();
  const { client, projectId, detail, environment, canWrite, reload } = useProjectScope();
  const variables = variablesFor(detail.variables, environment?.id ?? null, service.id).sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const save = async (variable: HostingVariable, value: HostingVariableInputValue) => {
    setError(null);
    try {
      await client.upsertVariable(projectId, {
        name: variable.name,
        environmentId: variable.environmentId,
        serviceId: variable.serviceId,
        value,
      });
      await reload();
    } catch (e) {
      setError(errorText(e, gt("Could not save the variable.")));
    }
  };

  const remove = async (variable: HostingVariable) => {
    setError(null);
    try {
      await client.deleteVariable(projectId, variable.id);
      await reload();
    } catch (e) {
      setError(errorText(e, gt("Could not remove the variable.")));
    }
  };

  return (
    <div className="space-y-3">
      <ErrorLine message={error} />
      {variables.length === 0 && !adding ? (
        <p className="text-sm text-on-surface-faint">
          <T>No variables</T>
        </p>
      ) : null}
      {variables.length > 0 ? (
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-on-surface-faint">
              <th className="w-[38%] pb-1.5 font-medium">{gt("Name")}</th>
              <th className="pb-1.5 font-medium">{gt("Value")}</th>
              <th className="w-20 pb-1.5 font-medium">
                <span className="sr-only">{gt("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {variables.map((v) => (
              <VariableRow
                key={v.id}
                variable={v}
                databases={detail.databases}
                canWrite={canWrite}
                onSave={(value) => save(v, value)}
                onRemove={() => remove(v)}
              />
            ))}
          </tbody>
        </table>
      ) : null}
      {adding ? (
        <AddVariableForm service={service} onDone={() => setAdding(false)} />
      ) : canWrite ? (
        <button type="button" className={SECONDARY} onClick={() => setAdding(true)}>
          <Glyph name="plus" size={13} />
          <T>Add variable</T>
        </button>
      ) : null}
    </div>
  );
}

function VariableRow({
  variable,
  databases,
  canWrite,
  onSave,
  onRemove,
}: {
  variable: HostingVariable;
  databases: readonly HostingDatabase[];
  canWrite: boolean;
  onSave: (value: HostingVariableInputValue) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const value = variable.value;
  const scope = [
    variable.serviceId === null ? gt("All services") : null,
    variable.environmentId === null ? gt("All environments") : null,
  ].filter((s): s is string => s !== null);

  const commit = async () => {
    if (draft === null) return;
    const next = draft;
    setDraft(null);
    if (value.kind === "plain" && next === value.value) return;
    if (value.kind === "secret" && next === "") return;
    await onSave(
      value.kind === "secret" ? { kind: "secret", value: next } : { kind: "plain", value: next },
    );
  };

  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-2">
        <div className="truncate font-mono text-xs text-on-surface" title={variable.name}>
          {variable.name}
        </div>
        {scope.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {scope.map((s) => (
              <Chip key={s}>{s}</Chip>
            ))}
          </div>
        ) : null}
      </td>
      <td className="py-2 pr-2">
        {value.kind === "database" ? (
          <span className="inline-flex items-center gap-1 font-mono text-xs text-on-surface-secondary">
            <Glyph name="database" size={12} />
            {databaseName(databases, value.databaseId)}.{value.output}
          </span>
        ) : draft !== null ? (
          <input
            className={`${INPUT} font-mono text-xs`}
            type={value.kind === "secret" ? "password" : "text"}
            value={draft}
            autoFocus
            aria-label={gt("Value")}
            placeholder={value.kind === "secret" ? gt("New secret value") : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDraft(null);
              }
            }}
          />
        ) : (
          <button
            type="button"
            disabled={!canWrite}
            className="block w-full truncate rounded px-1 py-0.5 text-left font-mono text-xs text-on-surface-secondary hover:bg-surface-overlay disabled:hover:bg-transparent"
            title={canWrite ? gt("Edit") : undefined}
            onClick={() => setDraft(value.kind === "plain" ? value.value : "")}
          >
            {value.kind === "secret" ? (
              <span className="inline-flex items-center gap-1 text-on-surface-tertiary">
                <Glyph name="key" size={11} />
                {value.set ? MASK : gt("Not set")}
              </span>
            ) : value.value === "" ? (
              <span className="text-on-surface-faint">{gt("Empty")}</span>
            ) : (
              value.value
            )}
          </button>
        )}
      </td>
      <td className="py-2 text-right">
        {canWrite ? (
          <button
            type="button"
            className={GHOST}
            aria-label={gt("Remove variable")}
            title={gt("Remove variable")}
            onClick={() => void onRemove()}
          >
            <Glyph name="trash" size={13} />
          </button>
        ) : null}
      </td>
    </tr>
  );
}

function AddVariableForm({ service, onDone }: { service: HostingService; onDone: () => void }) {
  const gt = useGT();
  const { client, projectId, detail, environment, reload } = useProjectScope();
  const nameId = useId();
  const valueId = useId();
  const dbId = useId();
  const outputId = useId();
  const listId = useId();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("plain");
  const [value, setValue] = useState("");
  const [databaseId, setDatabaseId] = useState(detail.databases[0]?.id ?? "");
  const [output, setOutput] = useState("url");
  const [scope, setScope] = useState<"service" | "all">("service");
  const [envScope, setEnvScope] = useState<"this" | "all">("all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const database = detail.databases.find((d) => d.id === databaseId) ?? null;
  const nameProblem = name && !VARIABLE_NAME.test(name) ? gt("Use A-Z, 0-9 and _.") : null;

  const submit = async () => {
    if (!name || nameProblem) return;
    const input: HostingVariableInputValue =
      kind === "database"
        ? { kind: "database", databaseId, output }
        : kind === "secret"
          ? { kind: "secret", value }
          : { kind: "plain", value };
    setSaving(true);
    setError(null);
    try {
      await client.upsertVariable(projectId, {
        name,
        serviceId: scope === "service" ? service.id : null,
        environmentId: envScope === "this" ? (environment?.id ?? null) : null,
        value: input,
      });
      await reload();
      onDone();
    } catch (e) {
      setError(errorText(e, gt("Could not save the variable.")));
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-surface p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<Kind>
          label={gt("Kind")}
          value={kind}
          onChange={setKind}
          options={[
            { id: "plain", label: gt("Plain") },
            { id: "secret", label: gt("Secret") },
            {
              id: "database",
              label: gt("Reference"),
              disabled: detail.databases.length === 0,
            },
          ]}
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={nameId} className={LABEL}>
            {gt("Name")}
          </label>
          <input
            id={nameId}
            className={`${INPUT} font-mono`}
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))}
            placeholder="API_URL"
          />
        </div>
        {kind === "database" ? (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={dbId} className={LABEL}>
                {gt("Database")}
              </label>
              <select
                id={dbId}
                className={SELECT}
                value={databaseId}
                onChange={(e) => setDatabaseId(e.target.value)}
              >
                {detail.databases.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={outputId} className={LABEL}>
                {gt("Output")}
              </label>
              <input
                id={outputId}
                list={listId}
                className={`${INPUT} font-mono`}
                value={output}
                onChange={(e) => setOutput(e.target.value)}
              />
              <datalist id={listId}>
                {(database ? OUTPUT_SUGGESTIONS[database.kind] : []).map((o) => (
                  <option key={o} value={o} />
                ))}
              </datalist>
            </div>
          </div>
        ) : (
          <div>
            <label htmlFor={valueId} className={LABEL}>
              {gt("Value")}
            </label>
            <input
              id={valueId}
              className={`${INPUT} font-mono`}
              type={kind === "secret" ? "password" : "text"}
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={gt("Services")}
          value={scope}
          onChange={setScope}
          options={[
            { id: "service", label: gt("This service") },
            { id: "all", label: gt("All services") },
          ]}
        />
        <Segmented
          label={gt("Environments")}
          value={envScope}
          onChange={setEnvScope}
          options={[
            { id: "all", label: gt("All environments") },
            { id: "this", label: gt("This environment"), disabled: !environment },
          ]}
        />
      </div>
      <ErrorLine message={nameProblem ?? error} />
      <div className="flex justify-end gap-2">
        <button type="button" className={SECONDARY} onClick={onDone}>
          <T>Cancel</T>
        </button>
        <button
          type="submit"
          className={PRIMARY}
          disabled={saving || !name || nameProblem !== null || (kind === "database" && !databaseId)}
        >
          {gt("Add")}
        </button>
      </div>
    </form>
  );
}
