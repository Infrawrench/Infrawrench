import { useEffect, useMemo, useState } from "react";
import { useGT } from "gt-react";
import {
  CRYPTO_DISMISSAL_REASON_MAX_LENGTH,
  QUANTUM_STATUSES,
  compareCryptoAssetsByUrgency,
  type CryptoAssetRow,
  type CryptoInventorySource,
  type CryptoPriority,
  type QuantumStatus,
} from "@infrawrench/client-core";

import { useDataString } from "../i18n/data-strings.js";
import type { CryptoClient, CryptoResourceRef } from "./client.js";
import {
  STATUS_BADGE_CLASSES,
  errorText,
  formatInstant,
  useCryptoLabels,
  type CryptoLabels,
} from "./labels.js";

const PRIORITIES: readonly CryptoPriority[] = [1, 2, 3, 4];
const SELECT =
  "rounded-lg border border-border bg-surface-raised px-2 py-1 text-xs text-on-surface-secondary";
const HEAD = "px-3 py-2 text-left text-xs font-medium text-on-surface-tertiary whitespace-nowrap";

export interface CryptoAssetListProps {
  client: CryptoClient;
  title: string;
  /**
   * The sources this list shows. Each is asked for on its own and the answers
   * are put in one order, so one source is never merged into another; with
   * more than one, the list offers a source filter. Pass a stable array.
   */
  sources: readonly CryptoInventorySource[];
  /** Offer the account filter (only resource assets have an account). */
  accountFilter?: boolean | undefined;
  /** Bumped by the panel when something elsewhere changed what is listed. */
  reloadKey: number;
  /** Called after a dismissal or a restore, so the panel refreshes its counts. */
  onChanged: () => void;
  onOpenResource?: ((resource: CryptoResourceRef) => void) | undefined;
  /** What to say when nothing matches and no filter is set. */
  emptyText: string;
}

interface Loaded {
  assets: CryptoAssetRow[];
  totalCount: number;
}

function stringDetail(asset: CryptoAssetRow, key: string): string | null {
  const value = asset.detail[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** Where the asset is: the resource (a link when the host can open it), endpoint, key or file. */
function LocationCell({
  asset,
  labels,
  onOpenResource,
}: {
  asset: CryptoAssetRow;
  labels: CryptoLabels;
  onOpenResource?: ((resource: CryptoResourceRef) => void) | undefined;
}) {
  const gtData = useDataString();
  const location = asset.location;
  switch (location.kind) {
    case "resource": {
      const name = location.displayName ?? location.resourceId;
      const context = [
        stringDetail(asset, "resourceTypeName"),
        stringDetail(asset, "pluginName"),
        stringDetail(asset, "accountName"),
      ].filter((part): part is string => part !== null);
      const field = stringDetail(asset, "fieldLabel") ?? location.field ?? null;
      return (
        <>
          {onOpenResource ? (
            <button
              type="button"
              onClick={() => onOpenResource(location)}
              className="cursor-pointer text-left font-medium text-on-surface hover:underline"
            >
              {name}
            </button>
          ) : (
            <span className="font-medium text-on-surface">{name}</span>
          )}
          {context.length > 0 && (
            <span className="block text-xs text-on-surface-tertiary">
              {context.map((part, i) => (
                <span key={part}>
                  {i > 0 && " · "}
                  {i < 2 ? gtData(part) : part}
                </span>
              ))}
            </span>
          )}
          {field && <span className="block text-xs text-on-surface-faint">{gtData(field)}</span>}
        </>
      );
    }
    case "endpoint":
      return (
        <>
          <span className="font-medium text-on-surface">
            {location.host}:{location.port}
          </span>
          <span className="block text-xs uppercase text-on-surface-tertiary">
            {location.protocol}
          </span>
        </>
      );
    case "held-key":
      return (
        <>
          <span className="font-medium text-on-surface">{location.label ?? location.id}</span>
          <span className="block text-xs text-on-surface-tertiary">
            {labels.store(location.store)}
          </span>
        </>
      );
    case "file":
      return (
        <span className="font-mono text-xs text-on-surface">
          {location.path}:{location.line}
        </span>
      );
  }
}

/** The algorithm, and under it what the source knows beyond the common fields. */
function AlgorithmCell({ asset }: { asset: CryptoAssetRow }) {
  const gt = useGT();
  const gtData = useDataString();
  const value = stringDetail(asset, "value");
  const list = stringDetail(asset, "list");
  const note = stringDetail(asset, "note");
  const fingerprint = stringDetail(asset, "fingerprint");
  const tlsVersion = stringDetail(asset, "tlsVersion");
  const negotiatedGroup = stringDetail(asset, "negotiatedGroup");
  const sshBanner = stringDetail(asset, "sshBanner");
  const checkedAt = stringDetail(asset, "checkedAt");
  const lines: string[] = [];
  if (value && value !== asset.label) lines.push(gt("Configured as {value}", { value }));
  if (list) lines.push(gt("Offers {list}", { list }));
  if (asset.detail.hybridOffered === true) {
    lines.push(gt("A hybrid or post-quantum option is offered but is not preferred"));
  }
  if (tlsVersion) lines.push(tlsVersion);
  if (negotiatedGroup) lines.push(gt("Negotiated {group}", { group: negotiatedGroup }));
  if (sshBanner) lines.push(sshBanner);
  if (note) lines.push(gtData(note));
  if (checkedAt) lines.push(gt("Checked {when}", { when: formatInstant(checkedAt) }));
  return (
    <>
      <span className="font-mono text-xs text-on-surface">{asset.label}</span>
      {lines.map((line) => (
        <span key={line} className="block max-w-md break-words text-xs text-on-surface-tertiary">
          {line}
        </span>
      ))}
      {fingerprint && (
        <span className="block max-w-md truncate font-mono text-[11px] text-on-surface-faint">
          {fingerprint}
        </span>
      )}
    </>
  );
}

/**
 * One list of cryptography assets with its own filters: the infrastructure
 * table and the held keys table are both this. Rows are the server's order
 * (most urgent first). An asset can be accepted with a note, which moves it
 * to the dismissed view; the note and its author stay visible there and the
 * dismissal can be undone.
 */
export function CryptoAssetList({
  client,
  title,
  sources,
  accountFilter,
  reloadKey,
  onChanged,
  onOpenResource,
  emptyText,
}: CryptoAssetListProps) {
  const gt = useGT();
  const labels = useCryptoLabels();
  const [status, setStatus] = useState<QuantumStatus | "">("");
  const [priority, setPriority] = useState<CryptoPriority | 0>(0);
  const [source, setSource] = useState<CryptoInventorySource | "">("");
  const [accountId, setAccountId] = useState("");
  const [showDismissed, setShowDismissed] = useState(false);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Accounts seen in any answer so far, so a filtered answer keeps the options. */
  const [accounts, setAccounts] = useState<ReadonlyMap<string, string>>(new Map());
  /** Key of the asset whose reason box is open, if any. */
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<readonly string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    const wanted = source ? [source] : sources;
    Promise.all(
      wanted.map((one) =>
        client.assets({
          source: one,
          status: status || undefined,
          priority: priority || undefined,
          accountId: accountId || undefined,
          dismissed: showDismissed ? true : undefined,
        }),
      ),
    )
      .then((answers) => {
        if (cancelled) return;
        const assets = answers.flatMap((answer) => answer.assets);
        if (answers.length > 1) assets.sort(compareCryptoAssetsByUrgency);
        setData({ assets, totalCount: answers.reduce((sum, a) => sum + a.totalCount, 0) });
        setAccounts((known) => {
          let next: Map<string, string> | null = null;
          for (const asset of assets) {
            if (asset.location.kind !== "resource") continue;
            const id = asset.location.accountId;
            if (known.has(id) || next?.has(id)) continue;
            next ??= new Map(known);
            next.set(id, stringDetail(asset, "accountName") ?? id);
          }
          return next ?? known;
        });
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [client, sources, source, status, priority, accountId, showDismissed, reloadKey]);

  const accountOptions = useMemo(
    () => [...accounts.entries()].sort((a, b) => a[1].localeCompare(b[1])),
    [accounts],
  );
  const filtered = status !== "" || priority !== 0 || source !== "" || accountId !== "";
  const canDismiss = client.dismiss !== undefined;
  const canRestore = client.restore !== undefined;
  const hasAction = showDismissed ? canRestore : canDismiss;

  async function run(key: string, action: () => Promise<void>): Promise<void> {
    setPending((keys) => [...keys, key]);
    setActionError(null);
    try {
      await action();
      setDismissing(null);
      setReason("");
      onChanged();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setPending((keys) => keys.filter((k) => k !== key));
    }
  }

  return (
    <section className="mb-8">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-on-surface">
          {title}
          {data !== null && (
            <span className="ml-2 font-normal tabular-nums text-on-surface-faint">
              {data.totalCount}
            </span>
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={gt("Filter by status")}
            value={status}
            onChange={(e) => setStatus(e.target.value as QuantumStatus | "")}
            className={SELECT}
          >
            <option value="">{gt("Any status")}</option>
            {QUANTUM_STATUSES.map((s) => (
              <option key={s} value={s}>
                {labels.status(s)}
              </option>
            ))}
          </select>
          <select
            aria-label={gt("Filter by priority")}
            value={priority}
            onChange={(e) => setPriority(Number(e.target.value) as CryptoPriority | 0)}
            className={SELECT}
          >
            <option value={0}>{gt("Any priority")}</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {gt("{priority}: {label}", { priority: p, label: labels.priority(p) })}
              </option>
            ))}
          </select>
          {sources.length > 1 && (
            <select
              aria-label={gt("Filter by source")}
              value={source}
              onChange={(e) => setSource(e.target.value as CryptoInventorySource | "")}
              className={SELECT}
            >
              <option value="">{gt("Any source")}</option>
              {sources.map((s) => (
                <option key={s} value={s}>
                  {labels.source(s)}
                </option>
              ))}
            </select>
          )}
          {accountFilter && accountOptions.length > 0 && (
            <select
              aria-label={gt("Filter by account")}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className={SELECT}
            >
              <option value="">{gt("Any account")}</option>
              {accountOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <label className="inline-flex items-center gap-1.5 text-xs text-on-surface-secondary">
            <input
              type="checkbox"
              checked={showDismissed}
              onChange={(e) => {
                setShowDismissed(e.target.checked);
                setDismissing(null);
              }}
            />
            {gt("Show dismissed")}
          </label>
        </div>
      </div>

      {error != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {data === null
            ? gt("Couldn't load the assets: {error}", { error })
            : gt("Couldn't refresh; showing the last loaded assets. {error}", { error })}
        </p>
      )}
      {actionError != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {actionError}
        </p>
      )}
      {data === null && error == null && (
        <p role="status" className="text-sm text-on-surface-faint">
          {gt("Loading…")}
        </p>
      )}

      {data !== null && data.assets.length === 0 && (
        <p className="text-sm text-on-surface-faint">
          {showDismissed
            ? gt("Nothing is dismissed.")
            : filtered
              ? gt("Nothing matches these filters.")
              : emptyText}
        </p>
      )}

      {data !== null && data.assets.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={HEAD}>
                  {gt("Location")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Algorithm")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Usage")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Status")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Priority")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Confidence")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Source")}
                </th>
                {hasAction && (
                  <th scope="col" className={HEAD}>
                    <span className="sr-only">{gt("Actions")}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.assets.map((asset) => {
                const busy = pending.includes(asset.key);
                const editing = dismissing === asset.key && canDismiss && !asset.dismissal;
                return (
                  <tr
                    key={asset.key}
                    className="border-b border-border last:border-b-0 hover:bg-surface-raised"
                  >
                    <td className="px-3 py-2.5 align-top">
                      <LocationCell asset={asset} labels={labels} onOpenResource={onOpenResource} />
                    </td>
                    <td className="px-3 py-2.5 align-top">
                      <AlgorithmCell asset={asset} />
                      {asset.dismissal && (
                        <span className="block max-w-md text-xs text-on-surface-faint">
                          {gt("Dismissed {date}", {
                            date: formatInstant(asset.dismissal.dismissedAt),
                          })}
                          {asset.dismissal.dismissedBy
                            ? gt(" by {who}", { who: asset.dismissal.dismissedBy })
                            : ""}
                          {asset.dismissal.reason ? `: ${asset.dismissal.reason}` : ""}
                        </span>
                      )}
                      {editing && (
                        <span className="mt-2 flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            autoFocus
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            maxLength={CRYPTO_DISMISSAL_REASON_MAX_LENGTH}
                            placeholder={gt("Why is this acceptable? (optional)")}
                            aria-label={gt("Reason for dismissing {algorithm}", {
                              algorithm: asset.label,
                            })}
                            className="min-w-56 flex-1 rounded-lg border border-border bg-surface-raised px-2 py-1 text-xs text-on-surface"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const dismiss = client.dismiss;
                              if (dismiss) void run(asset.key, () => dismiss(asset.key, reason));
                            }}
                            className="rounded-lg border border-border px-2 py-1 text-xs text-on-surface hover:bg-surface-overlay disabled:opacity-50"
                          >
                            {busy ? gt("Dismissing…") : gt("Confirm")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDismissing(null);
                              setReason("");
                            }}
                            className="text-xs text-on-surface-tertiary hover:text-on-surface-secondary"
                          >
                            {gt("Cancel")}
                          </button>
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 align-top whitespace-nowrap text-xs text-on-surface-secondary">
                      {labels.usage(asset.usage)}
                    </td>
                    <td className="px-3 py-2.5 align-top whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE_CLASSES[asset.status]}`}
                      >
                        {labels.status(asset.status)}
                      </span>
                    </td>
                    <td
                      className="px-3 py-2.5 align-top whitespace-nowrap text-xs tabular-nums text-on-surface-secondary"
                      title={labels.priority(asset.priority)}
                    >
                      {asset.priority}
                    </td>
                    <td className="px-3 py-2.5 align-top whitespace-nowrap text-xs text-on-surface-secondary">
                      {labels.confidence(asset.confidence)}
                    </td>
                    <td className="px-3 py-2.5 align-top whitespace-nowrap">
                      <span className="rounded-md border border-border px-2 py-0.5 text-xs text-on-surface-tertiary">
                        {labels.source(asset.source)}
                      </span>
                    </td>
                    {hasAction && (
                      <td className="px-3 py-2.5 align-top whitespace-nowrap text-right">
                        {asset.dismissal ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const restore = client.restore;
                              if (restore) void run(asset.key, () => restore(asset.key));
                            }}
                            className="text-xs text-on-surface-tertiary hover:text-on-surface-secondary disabled:opacity-50"
                          >
                            {busy ? gt("Restoring…") : gt("Restore")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setActionError(null);
                              setReason("");
                              setDismissing(dismissing === asset.key ? null : asset.key);
                            }}
                            className="text-xs text-on-surface-tertiary hover:text-on-surface-secondary disabled:opacity-50"
                          >
                            {gt("Dismiss")}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data !== null && data.totalCount > data.assets.length && (
        <p className="mt-2 text-xs text-on-surface-faint">
          {gt("Showing the {shown} most urgent of {total}.", {
            shown: data.assets.length,
            total: data.totalCount,
          })}
        </p>
      )}
    </section>
  );
}
