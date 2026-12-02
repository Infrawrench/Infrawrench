import { useEffect, useId, useMemo, useState } from "react";
import { T, useGT } from "gt-react";
import {
  HOSTING_PREVIEW_STRATEGIES,
  type HostingDatabaseKind,
  type HostingDatabaseSource,
  type HostingPreviewStrategy,
} from "@infrawrench/client-core";
import { CreateResourceModal } from "../components/CreateResourceModal.js";
import { Modal } from "../components/Modal.js";
import { FieldRenderer } from "../components/create-resource/FieldRenderer.js";
import { useCreateResourceForm } from "../hooks/useCreateResourceForm.js";
import type {
  HostingAttachableResource,
  HostingDatabaseCreateInput,
  HostingDatabaseOption,
} from "./client.js";
import { useProjectScope } from "./context.js";
import { Glyph, databaseGlyph } from "./icons.js";
import { PluginGlyph } from "./nodes.js";
import {
  ErrorLine,
  INPUT,
  LABEL,
  PRIMARY,
  SECONDARY,
  SELECT,
  Segmented,
  errorText,
  useHostingLabels,
} from "./parts.js";

const DEFAULT_VARIABLE: Record<HostingDatabaseKind, string> = {
  postgres: "DATABASE_URL",
  mysql: "DATABASE_URL",
  redis: "REDIS_URL",
  mongodb: "MONGODB_URL",
  sqlite: "DATABASE_URL",
  "object-storage": "BUCKET_URL",
  queue: "QUEUE_URL",
};

/** Engine names stay as they are; the two generic kinds are translated. */
function useKindNames(): Record<HostingDatabaseKind, string> {
  const gt = useGT();
  return useMemo(
    () => ({
      postgres: "Postgres",
      mysql: "MySQL",
      redis: "Redis",
      mongodb: "MongoDB",
      sqlite: "SQLite",
      "object-storage": gt("Object storage"),
      queue: gt("Queue"),
    }),
    [gt],
  );
}

/**
 * A provider-account database: the plugin's own create form, region filled
 * from the environment's location, submitted as a hosting database.
 */
function ProviderCreateStep({
  option,
  accountId,
  base,
  region,
  onClose,
  onCreated,
}: {
  option: HostingDatabaseOption;
  accountId: string;
  base: HostingDatabaseCreateInput;
  region: string | null;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { client, projectId } = useProjectScope();
  const loadCreateConfig = client.loadCreateConfig;
  const form = useCreateResourceForm(
    {
      loadConfig: () => {
        if (!loadCreateConfig) return Promise.reject(new Error("unavailable"));
        return loadCreateConfig({
          accountId,
          pluginId: option.pluginId,
          resourceTypeId: option.resourceTypeId,
        });
      },
      create: async (fields) => {
        await client.createDatabase(projectId, { ...base, accountId, fields });
        onCreated();
      },
      ...(region ? { initialFields: { region } } : {}),
    },
    [accountId, option.pluginId, option.resourceTypeId],
  );
  return (
    <CreateResourceModal
      displayName={option.resourceTypeName}
      form={form}
      onClose={onClose}
      renderField={(f, value, onChange) => (
        <FieldRenderer
          key={f.key}
          field={f}
          value={value}
          onChange={onChange}
          formValues={form.fields}
        />
      )}
    />
  );
}

/** Add a database: ours, created in a connected account, or an existing one attached. */
export function AddDatabaseModal({ onClose }: { onClose: () => void }) {
  const gt = useGT();
  const labels = useHostingLabels();
  const kindNames = useKindNames();
  const { client, projectId, placements, logos, reload } = useProjectScope();
  const ids = {
    kind: useId(),
    provider: useId(),
    account: useId(),
    resource: useId(),
    name: useId(),
    variable: useId(),
    preview: useId(),
  };
  const [options, setOptions] = useState<HostingDatabaseOption[] | null>(null);
  const [source, setSource] = useState<HostingDatabaseSource>("provisioned");
  const [kind, setKind] = useState<HostingDatabaseKind | "">("");
  const [optionKey, setOptionKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [resources, setResources] = useState<HostingAttachableResource[] | null>(null);
  const [resourceId, setResourceId] = useState("");
  const [name, setName] = useState("");
  const [variable, setVariable] = useState("");
  const [variableTouched, setVariableTouched] = useState(false);
  const [preview, setPreview] = useState<HostingPreviewStrategy>("branch");
  const [step, setStep] = useState<"choose" | "provider">("choose");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.databaseOptions(projectId).then(
      (list) => !cancelled && setOptions(list),
      (e: unknown) => {
        if (cancelled) return;
        setOptions([]);
        setError(errorText(e, gt("Could not load database options.")));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, projectId, gt]);

  const forSource = useMemo(
    () => (options ?? []).filter((o) => o.sources.includes(source)),
    [options, source],
  );
  const kinds = useMemo(() => [...new Set(forSource.map((o) => o.kind))], [forSource]);
  const forKind = forSource.filter((o) => o.kind === kind);
  const keyOf = (o: HostingDatabaseOption) => `${o.pluginId}:${o.resourceTypeId}`;
  const option = forKind.find((o) => keyOf(o) === optionKey) ?? forKind[0] ?? null;
  const accounts = option?.accounts ?? [];
  const needsAccount = source !== "provisioned";

  // Each narrowing keeps the first choice valid.
  useEffect(() => {
    if (kinds.length > 0 && (kind === "" || !kinds.includes(kind))) setKind(kinds[0] ?? "");
  }, [kinds, kind]);
  useEffect(() => {
    if (option && keyOf(option) !== optionKey) setOptionKey(keyOf(option));
  }, [option, optionKey]);
  useEffect(() => {
    if (!needsAccount) return;
    if (!accounts.some((a) => a.id === accountId)) setAccountId(accounts[0]?.id ?? "");
  }, [accounts, accountId, needsAccount]);
  useEffect(() => {
    if (kind && !variableTouched) setVariable(DEFAULT_VARIABLE[kind]);
  }, [kind, variableTouched]);
  useEffect(() => {
    if (option && !option.branches && preview === "branch") setPreview("empty");
  }, [option, preview]);

  useEffect(() => {
    if (source !== "attached" || !accountId || !client.listAccountResources) {
      setResources(null);
      return;
    }
    let cancelled = false;
    setResources(null);
    client.listAccountResources(accountId).then(
      (list) => !cancelled && setResources(list),
      () => !cancelled && setResources([]),
    );
    return () => {
      cancelled = true;
    };
  }, [client, source, accountId]);
  const attachable = (resources ?? []).filter((r) => r.resourceTypeId === option?.resourceTypeId);
  useEffect(() => {
    if (source === "attached" && !attachable.some((r) => r.id === resourceId)) {
      setResourceId(attachable[0]?.id ?? "");
    }
  }, [source, attachable, resourceId]);

  const base: HostingDatabaseCreateInput | null =
    option && kind
      ? {
          name: name.trim() || kind,
          kind,
          source,
          pluginId: option.pluginId,
          resourceTypeId: option.resourceTypeId,
          previewStrategy: preview,
          ...(variable.trim() ? { variableName: variable.trim() } : {}),
        }
      : null;

  /** The region nearest the environment's location among the account's placements. */
  const region = useMemo(() => {
    const placement = placements?.find(
      (p) => p.placement.kind === "account" && p.placement.accountId === accountId,
    );
    const nearest = placement?.regions
      .slice()
      .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity))[0];
    return nearest?.id ?? null;
  }, [placements, accountId]);

  const submit = async () => {
    if (!base) return;
    if (source === "provider") {
      setStep("provider");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await client.createDatabase(projectId, {
        ...base,
        ...(source === "attached" ? { accountId, resourceId } : {}),
        ...(source === "attached" && !name.trim()
          ? { name: attachable.find((r) => r.id === resourceId)?.displayName ?? base.name }
          : {}),
      });
      await reload();
      onClose();
    } catch (e) {
      setError(errorText(e, gt("Could not add the database.")));
      setSaving(false);
    }
  };

  if (step === "provider" && option && base) {
    return (
      <ProviderCreateStep
        option={option}
        accountId={accountId}
        base={base}
        region={region}
        onClose={() => setStep("choose")}
        onCreated={() => {
          void reload();
          onClose();
        }}
      />
    );
  }

  const canSubmit =
    base !== null &&
    !saving &&
    (!needsAccount || accountId !== "") &&
    (source !== "attached" || resourceId !== "") &&
    (source !== "provider" || client.loadCreateConfig !== undefined);

  return (
    <Modal onClose={onClose} ariaLabel={gt("Add a database")}>
      <form
        className="w-[min(34rem,92vw)] rounded-xl border border-border bg-surface-raised p-5 shadow-xl"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-on-surface">{gt("Add a database")}</h2>
          <button
            type="button"
            className="rounded-md p-1 text-on-surface-faint hover:bg-surface-overlay hover:text-on-surface"
            aria-label={gt("Close")}
            onClick={onClose}
          >
            <Glyph name="close" size={16} />
          </button>
        </div>
        <div className="space-y-4">
          <Segmented
            label={gt("Where it lives")}
            value={source}
            onChange={setSource}
            options={[
              { id: "provisioned", label: gt("Infrawrench") },
              { id: "provider", label: gt("In my account") },
              { id: "attached", label: gt("Attach existing") },
            ]}
          />
          {options !== null && forSource.length === 0 ? (
            <p className="text-sm text-on-surface-faint">
              {source === "provisioned" ? (
                <T>No database can be provisioned here yet.</T>
              ) : (
                <T>Connect an account with a database service to use this.</T>
              )}
            </p>
          ) : null}
          {forSource.length > 0 ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={ids.kind} className={LABEL}>
                    {gt("Kind")}
                  </label>
                  <select
                    id={ids.kind}
                    className={SELECT}
                    value={kind}
                    onChange={(e) => setKind(e.target.value as HostingDatabaseKind)}
                  >
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {kindNames[k]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={ids.provider} className={LABEL}>
                    {gt("Service")}
                  </label>
                  <select
                    id={ids.provider}
                    className={SELECT}
                    value={option ? keyOf(option) : ""}
                    onChange={(e) => setOptionKey(e.target.value)}
                  >
                    {forKind.map((o) => (
                      <option key={keyOf(o)} value={keyOf(o)}>
                        {o.pluginName} {o.resourceTypeName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {option ? (
                <div className="flex items-center gap-2 text-xs text-on-surface-tertiary">
                  <Glyph name={databaseGlyph(option.kind)} size={13} />
                  <PluginGlyph svg={logos[option.pluginId]} size={13} />
                  {option.pluginName}
                  {" · "}
                  {labels.source[source]}
                </div>
              ) : null}
              {needsAccount ? (
                <div>
                  <label htmlFor={ids.account} className={LABEL}>
                    {gt("Account")}
                  </label>
                  <select
                    id={ids.account}
                    className={SELECT}
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                  >
                    {accounts.length === 0 ? <option value="">{gt("No account")}</option> : null}
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              {source === "attached" ? (
                <div>
                  <label htmlFor={ids.resource} className={LABEL}>
                    {gt("Database")}
                  </label>
                  <select
                    id={ids.resource}
                    className={SELECT}
                    disabled={resources === null}
                    value={resourceId}
                    onChange={(e) => setResourceId(e.target.value)}
                  >
                    {resources === null ? <option value="">{gt("Loading...")}</option> : null}
                    {resources !== null && attachable.length === 0 ? (
                      <option value="">{gt("None found in this account")}</option>
                    ) : null}
                    {attachable.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={ids.name} className={LABEL}>
                    {gt("Name")}
                  </label>
                  <input
                    id={ids.name}
                    className={INPUT}
                    value={name}
                    placeholder={kind || undefined}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={ids.variable} className={LABEL}>
                    {gt("Connection variable")}
                  </label>
                  <input
                    id={ids.variable}
                    className={`${INPUT} font-mono`}
                    value={variable}
                    onChange={(e) => {
                      setVariable(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"));
                      setVariableTouched(true);
                    }}
                  />
                </div>
              </div>
              {source !== "attached" ? (
                <div>
                  <label htmlFor={ids.preview} className={LABEL}>
                    {gt("Each preview environment gets")}
                  </label>
                  <select
                    id={ids.preview}
                    className={SELECT}
                    value={preview}
                    onChange={(e) => setPreview(e.target.value as HostingPreviewStrategy)}
                  >
                    {HOSTING_PREVIEW_STRATEGIES.filter(
                      (s) => s !== "branch" || option?.branches,
                    ).map((s) => (
                      <option key={s} value={s}>
                        {labels.preview[s]}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </>
          ) : null}
          {options === null ? (
            <p className="text-sm text-on-surface-faint">
              <T>Loading...</T>
            </p>
          ) : null}
          <ErrorLine message={error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>
            <T>Cancel</T>
          </button>
          <button type="submit" className={PRIMARY} disabled={!canSubmit}>
            {source === "provider"
              ? gt("Continue")
              : saving
                ? gt("Adding...")
                : source === "attached"
                  ? gt("Attach")
                  : gt("Add database")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
