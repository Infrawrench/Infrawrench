import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import {
  HOSTING_PREVIEW_STRATEGIES,
  type HostingDatabase,
  type HostingPreviewStrategy,
} from "@infrawrench/client-core";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal.js";
import type { HostingDatabaseOption } from "./client.js";
import { Drawer } from "./Drawer.js";
import { useProjectScope } from "./context.js";
import { Glyph, databaseGlyph } from "./icons.js";
import { PluginGlyph } from "./nodes.js";
import {
  Chip,
  DANGER,
  ErrorLine,
  INPUT,
  LABEL,
  PRIMARY,
  SECONDARY,
  SECTION_TITLE,
  SELECT,
  errorText,
  formatDateTime,
  useHostingLabels,
} from "./parts.js";

type Tab = "overview" | "settings";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-baseline gap-3 py-1.5 text-sm">
      <dt className="text-on-surface-tertiary">{label}</dt>
      <dd className="min-w-0 text-on-surface">{children}</dd>
    </div>
  );
}

/** A database node: what it is, who uses it, its preview strategy, moving and deleting it. */
export function DatabaseDrawer({
  database,
  onClose,
}: {
  database: HostingDatabase;
  onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const labels = useHostingLabels();
  const { client, projectId, detail, canWrite, reload, logos, openResource } = useProjectScope();
  const nameId = useId();
  const previewId = useId();
  const accountId = useId();
  const [tab, setTab] = useState<Tab>("overview");
  const [name, setName] = useState(database.name);
  const [preview, setPreview] = useState<HostingPreviewStrategy>(database.previewStrategy);
  const [options, setOptions] = useState<HostingDatabaseOption[] | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [confirmMove, setConfirmMove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setName(database.name);
    setPreview(database.previewStrategy);
  }, [database]);

  useEffect(() => {
    if (tab !== "settings" || database.source !== "provisioned" || options) return;
    let cancelled = false;
    client.databaseOptions(projectId).then(
      (list) => !cancelled && setOptions(list),
      () => !cancelled && setOptions([]),
    );
    return () => {
      cancelled = true;
    };
  }, [tab, database.source, client, projectId, options]);

  const references = useMemo(
    () =>
      detail.variables.filter(
        (v) => v.value.kind === "database" && v.value.databaseId === database.id,
      ),
    [detail.variables, database.id],
  );
  const serviceName = (id: string | null) =>
    id === null ? gt("All services") : (detail.services.find((s) => s.id === id)?.name ?? id);
  const environmentName = (id: string | null) =>
    id === null
      ? gt("All environments")
      : (detail.environments.find((e) => e.id === id)?.name ?? id);

  /** Connected accounts that can hold this kind of database, for the move. */
  const moveAccounts = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; pluginId: string }>();
    for (const o of options ?? []) {
      if (o.kind !== database.kind || !o.sources.includes("provider")) continue;
      for (const a of o.accounts) seen.set(a.id, { ...a, pluginId: o.pluginId });
    }
    return [...seen.values()];
  }, [options, database.kind]);

  const dirty = name.trim() !== database.name || preview !== database.previewStrategy;
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  };

  const canOpen =
    openResource && database.accountId && database.resourceId
      ? () =>
          openResource({
            accountId: database.accountId as string,
            resourceId: database.resourceId as string,
            pluginId: database.pluginId,
            resourceTypeId: database.resourceTypeId,
          })
      : null;

  return (
    <Drawer<Tab>
      title={database.name}
      icon={<Glyph name={databaseGlyph(database.kind)} size={16} />}
      subtitle={
        <span className="inline-flex items-center gap-1.5">
          <PluginGlyph svg={logos[database.pluginId]} size={12} />
          {labels.source[database.source]}
        </span>
      }
      tabs={[
        { id: "overview", label: gt("Overview") },
        { id: "settings", label: gt("Settings") },
      ]}
      tab={tab}
      onTab={setTab}
      onClose={onClose}
      actions={
        canOpen ? (
          <button
            type="button"
            className="rounded-md p-1.5 text-on-surface-faint hover:bg-surface-overlay hover:text-on-surface"
            aria-label={gt("Open the resource")}
            title={gt("Open the resource")}
            onClick={canOpen}
          >
            <Glyph name="external" size={15} />
          </button>
        ) : null
      }
    >
      {tab === "overview" ? (
        <div className="space-y-5">
          <dl className="divide-y divide-border">
            <Row label={gt("Status")}>
              <Chip
                tone={
                  database.status === "ready"
                    ? "success"
                    : database.status === "failed"
                      ? "danger"
                      : "warning"
                }
              >
                {database.status === "ready"
                  ? gt("Ready")
                  : database.status === "creating"
                    ? gt("Creating")
                    : database.status === "failed"
                      ? gt("Failed")
                      : database.status === "moving"
                        ? gt("Moving")
                        : gt("Deleting")}
              </Chip>
              {database.statusMessage ? (
                <p className="mt-1 text-xs text-on-surface-tertiary">{database.statusMessage}</p>
              ) : null}
            </Row>
            <Row label={gt("Source")}>{labels.source[database.source]}</Row>
            <Row label={gt("Region")}>{database.region ?? gt("Not yet known")}</Row>
            <Row label={gt("Previews get")}>{labels.preview[database.previewStrategy]}</Row>
            {database.resourceId ? (
              <Row label={gt("Resource")}>
                <span className="font-mono text-xs">{database.resourceId}</span>
              </Row>
            ) : null}
            <Row label={gt("Created")}>{formatDateTime(database.createdAt, locale)}</Row>
          </dl>
          <section className="space-y-2">
            <h3 className={SECTION_TITLE}>{gt("Connection variables")}</h3>
            {references.length === 0 ? (
              <p className="text-sm text-on-surface-faint">
                <T>
                  No service reads this database yet. Add a reference from a service's variables.
                </T>
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {references.map((v) => (
                  <li key={v.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <span className="font-mono text-on-surface">{v.name}</span>
                    <span className="text-on-surface-faint">
                      {v.value.kind === "database" ? v.value.output : ""}
                    </span>
                    <span className="ml-auto truncate text-xs text-on-surface-tertiary">
                      {serviceName(v.serviceId)} · {environmentName(v.environmentId)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {canOpen ? (
            <button type="button" className={SECONDARY} onClick={canOpen}>
              <Glyph name="external" size={13} />
              <T>Open in resource view</T>
            </button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-6">
          <section className="space-y-3">
            <div>
              <label htmlFor={nameId} className={LABEL}>
                {gt("Name")}
              </label>
              <input
                id={nameId}
                className={INPUT}
                disabled={!canWrite || busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor={previewId} className={LABEL}>
                {gt("Each preview environment gets")}
              </label>
              <select
                id={previewId}
                className={SELECT}
                disabled={!canWrite || busy}
                value={preview}
                onChange={(e) => setPreview(e.target.value as HostingPreviewStrategy)}
              >
                {HOSTING_PREVIEW_STRATEGIES.map((s) => (
                  <option key={s} value={s}>
                    {labels.preview[s]}
                  </option>
                ))}
              </select>
            </div>
            {canWrite ? (
              <div className="flex justify-end">
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={!dirty || busy || !name.trim()}
                  onClick={() =>
                    void run(
                      () =>
                        client.updateDatabase(projectId, database.id, {
                          name: name.trim(),
                          previewStrategy: preview,
                        }),
                      gt("Could not save the database."),
                    )
                  }
                >
                  {gt("Save")}
                </button>
              </div>
            ) : null}
          </section>

          {database.source === "provisioned" && canWrite ? (
            <section className="space-y-3 rounded-lg border border-border p-3">
              <h3 className={SECTION_TITLE}>{gt("Move to my account")}</h3>
              <p className="text-sm text-on-surface-secondary">
                <T>
                  Copies the data into a database in one of your connected accounts, then points
                  every reference at it. The copy here is removed once the move finishes.
                </T>
              </p>
              <div>
                <label htmlFor={accountId} className={LABEL}>
                  {gt("Account")}
                </label>
                <select
                  id={accountId}
                  className={SELECT}
                  disabled={busy || options === null}
                  value={moveTo}
                  onChange={(e) => {
                    setMoveTo(e.target.value);
                    setConfirmMove(false);
                  }}
                >
                  <option value="">
                    {options === null ? gt("Loading...") : gt("Choose an account")}
                  </option>
                  {moveAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                {options && moveAccounts.length === 0 ? (
                  <p className="mt-1 text-xs text-on-surface-faint">
                    <T>No connected account can hold this kind of database.</T>
                  </p>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                {confirmMove ? (
                  <>
                    <button
                      type="button"
                      className={SECONDARY}
                      onClick={() => setConfirmMove(false)}
                    >
                      <T>Cancel</T>
                    </button>
                    <button
                      type="button"
                      className={PRIMARY}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => client.moveDatabase(projectId, database.id, moveTo),
                          gt("Could not start the move."),
                        ).then(() => setConfirmMove(false))
                      }
                    >
                      <T>
                        Move to <Var>{moveAccounts.find((a) => a.id === moveTo)?.name ?? ""}</Var>
                      </T>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className={SECONDARY}
                    disabled={!moveTo || busy}
                    onClick={() => setConfirmMove(true)}
                  >
                    <T>Move</T>
                  </button>
                )}
              </div>
            </section>
          ) : null}

          <ErrorLine message={error} />

          {canWrite ? (
            <section className="space-y-2 rounded-lg border border-border p-3">
              <h3 className={SECTION_TITLE}>{gt("Danger zone")}</h3>
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-on-surface-secondary">
                  {database.source !== "provisioned" ? (
                    <T>Forget this database. The database itself is not touched.</T>
                  ) : (
                    <T>Delete this database and its data.</T>
                  )}
                </p>
                <button type="button" className={DANGER} onClick={() => setDeleting(true)}>
                  {database.source !== "provisioned" ? gt("Detach") : gt("Delete")}
                </button>
              </div>
            </section>
          ) : null}
        </div>
      )}
      {deleting ? (
        <ConfirmDeleteModal
          kind={gt("database")}
          name={database.name}
          summary={
            database.source !== "provisioned" ? (
              <T>Only the project forgets it. The database stays in your account with its data.</T>
            ) : undefined
          }
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            await client.deleteDatabase(projectId, database.id);
            setDeleting(false);
            onClose();
            await reload();
          }}
        />
      ) : null}
    </Drawer>
  );
}
