import { useEffect, useRef, useState, type FormEvent } from "react";
import { useGT } from "gt-react";
import {
  parseCryptoEndpointValue,
  type CryptoEndpoint,
  type CryptoEndpointListResponse,
} from "@infrawrench/client-core";

import { INPUT, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../settings/styles.js";
import type { CryptoEndpointsClient, CryptoResourceRef } from "./client.js";
import {
  ENDPOINT_STATUS_BADGE_CLASSES,
  errorText,
  formatInstant,
  useCryptoLabels,
} from "./labels.js";

const HEAD = "px-3 py-2 text-left text-xs font-medium text-on-surface-tertiary whitespace-nowrap";
const CELL = "px-3 py-2.5 align-top text-xs text-on-surface-secondary";
const ROW_ACTION =
  "text-xs text-on-surface-tertiary hover:text-on-surface-secondary disabled:opacity-50";
/** SSH servers list a dozen methods; the first few say which family leads. */
const KEX_SHOWN = 3;

type Protocol = "tls" | "ssh";

interface EndpointForm {
  /** The endpoint being edited, or null when adding one. */
  id: string | null;
  host: string;
  port: string;
  protocol: Protocol;
}

const EMPTY_FORM: EndpointForm = { id: null, host: "", port: "", protocol: "tls" };

export interface CryptoEndpointsProps {
  client: CryptoEndpointsClient;
  /** Bumped by the panel when something elsewhere changed what is listed. */
  reloadKey: number;
  /** Called after a probe or an edit, so the panel refreshes its counts and assets. */
  onChanged: () => void;
  onOpenResource?: ((resource: CryptoResourceRef) => void) | undefined;
}

/**
 * The endpoints probes go to: the ones discovery read from synced resources
 * and the ones added by hand, each with what its latest probe saw. An
 * endpoint a probe could not reach reads as unreachable and never as
 * vulnerable.
 *
 * The controls follow the client: "Probe now" when it has `probe`, the form
 * and the row edits when it has `create`, `update` and `remove`.
 */
export function CryptoEndpoints({
  client,
  reloadKey,
  onChanged,
  onOpenResource,
}: CryptoEndpointsProps) {
  const gt = useGT();
  const labels = useCryptoLabels();
  const [data, setData] = useState<CryptoEndpointListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<readonly string[]>([]);
  /** Endpoints probed from here within the cooldown: their button waits it out. */
  const [cooling, setCooling] = useState<readonly string[]>([]);
  const [form, setForm] = useState<EndpointForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    client
      .list()
      .then((answer) => {
        if (!cancelled) setData(answer);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [client, reloadKey]);

  useEffect(() => {
    const pendingTimers = timers.current;
    return () => {
      for (const timer of pendingTimers) clearTimeout(timer);
    };
  }, []);

  async function run(id: string, action: () => Promise<void>): Promise<void> {
    setPending((ids) => [...ids, id]);
    setActionError(null);
    try {
      await action();
      onChanged();
    } catch (e) {
      // A refused probe (probing off, the cooldown, a disabled endpoint) is the
      // server's own sentence.
      setActionError(errorText(e));
    } finally {
      setPending((ids) => ids.filter((x) => x !== id));
    }
  }

  function probe(endpoint: CryptoEndpoint): void {
    const probeNow = client.probe;
    if (!probeNow || !data) return;
    void run(endpoint.id, async () => {
      const updated = await probeNow(endpoint.id);
      setData((current) =>
        current
          ? {
              ...current,
              endpoints: current.endpoints.map((e) => (e.id === updated.id ? updated : e)),
            }
          : current,
      );
      setCooling((ids) => [...ids, endpoint.id]);
      timers.current.push(
        setTimeout(
          () => setCooling((ids) => ids.filter((x) => x !== endpoint.id)),
          data.limits.probeNowCooldownSeconds * 1000,
        ),
      );
    });
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!form) return;
    setFormError(null);
    const portText = form.port.trim();
    const port = portText === "" ? undefined : Number(portText);
    if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
      setFormError(gt("The port is a number from 1 to 65535."));
      return;
    }
    // The server parses the same way; checking here says so before the request.
    if (parseCryptoEndpointValue(form.host, { port, protocol: form.protocol }) === null) {
      setFormError(
        gt(
          "Enter one hostname, a host and port, or an https:// address. Wildcards are not probed.",
        ),
      );
      return;
    }
    const input = {
      host: form.host.trim(),
      protocol: form.protocol,
      ...(port !== undefined ? { port } : {}),
    };
    setSaving(true);
    try {
      if (form.id === null) await client.create?.(input);
      else await client.update?.(form.id, input);
      setForm(null);
      onChanged();
    } catch (e) {
      setFormError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  const manualCount = data?.endpoints.filter((e) => e.origin === "manual").length ?? 0;
  const atManualLimit = data !== null && manualCount >= data.limits.manualPerOrganization;
  const hasRowActions =
    client.probe !== undefined || client.update !== undefined || client.remove !== undefined;

  return (
    <section className="mb-8">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-on-surface">
          {gt("Endpoints")}
          {data !== null && (
            <span className="ml-2 font-normal tabular-nums text-on-surface-faint">
              {data.endpoints.length}
            </span>
          )}
        </h2>
        {client.create && data !== null && form === null && (
          <button
            type="button"
            disabled={atManualLimit}
            title={
              atManualLimit
                ? gt("The limit of {limit} endpoints added by hand is reached.", {
                    limit: data.limits.manualPerOrganization,
                  })
                : undefined
            }
            onClick={() => {
              setFormError(null);
              setForm(EMPTY_FORM);
            }}
            className={SECONDARY_BUTTON}
          >
            {gt("Add endpoint")}
          </button>
        )}
      </div>

      {error != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {data === null
            ? gt("Couldn't load the endpoints: {error}", { error })
            : gt("Couldn't refresh; showing the last loaded endpoints. {error}", { error })}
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
      {data !== null && !data.probingEnabled && (
        <p className="mb-2 text-xs text-warning">
          {gt("Probing is off. What earlier probes saw is still shown.")}
        </p>
      )}
      {data !== null && data.discoveredOmitted > 0 && (
        <p className="mb-2 text-xs text-on-surface-tertiary">
          {gt(
            "{omitted} more discovered endpoints are past the limit of {limit} and are not kept or probed.",
            { omitted: data.discoveredOmitted, limit: data.limits.discoveredPerOrganization },
          )}
        </p>
      )}

      {form !== null && (
        <form
          onSubmit={(e) => void submit(e)}
          className="mb-3 flex flex-wrap items-end gap-3 rounded-xl border border-border p-4"
        >
          <label className="min-w-64 flex-1">
            <span className={LABEL}>{gt("Host")}</span>
            <input
              type="text"
              autoFocus
              required
              value={form.host}
              onChange={(e) => setForm({ ...form, host: e.target.value })}
              maxLength={2048}
              // i18n-ignore: an example hostname
              placeholder="api.example.com"
              className={INPUT}
            />
          </label>
          <label>
            <span className={LABEL}>{gt("Protocol")}</span>
            <select
              value={form.protocol}
              onChange={(e) => setForm({ ...form, protocol: e.target.value as Protocol })}
              className={INPUT}
            >
              <option value="tls">TLS</option>
              <option value="ssh">SSH</option>
            </select>
          </label>
          <label className="w-28">
            <span className={LABEL}>{gt("Port")}</span>
            <input
              type="text"
              inputMode="numeric"
              value={form.port}
              onChange={(e) => setForm({ ...form, port: e.target.value })}
              placeholder={form.protocol === "ssh" ? "22" : "443"}
              className={INPUT}
            />
          </label>
          <div className="flex items-center gap-2">
            <button type="submit" disabled={saving} className={PRIMARY_BUTTON}>
              {saving ? gt("Saving…") : form.id === null ? gt("Add") : gt("Save")}
            </button>
            <button type="button" onClick={() => setForm(null)} className={SECONDARY_BUTTON}>
              {gt("Cancel")}
            </button>
          </div>
          {formError != null && (
            <p role="alert" className="w-full text-xs text-danger">
              {formError}
            </p>
          )}
        </form>
      )}

      {data !== null && data.endpoints.length === 0 && (
        <p className="text-sm text-on-surface-faint">{gt("No endpoints yet.")}</p>
      )}

      {data !== null && data.endpoints.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={HEAD}>
                  {gt("Endpoint")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Status")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Last checked")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("TLS version")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Group")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("Certificate")}
                </th>
                <th scope="col" className={HEAD}>
                  {gt("SSH key exchange")}
                </th>
                {hasRowActions && (
                  <th scope="col" className={HEAD}>
                    <span className="sr-only">{gt("Actions")}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.endpoints.map((endpoint) => {
                const probed = endpoint.latestProbe;
                const busy = pending.includes(endpoint.id);
                const certificate = probed?.certificate ?? null;
                const kex = probed?.ssh?.kexAlgorithms ?? [];
                const resource = endpoint.resource;
                return (
                  <tr
                    key={endpoint.id}
                    className="border-b border-border last:border-b-0 hover:bg-surface-raised"
                  >
                    <td className="px-3 py-2.5 align-top">
                      <span
                        className={`font-medium ${endpoint.enabled ? "text-on-surface" : "text-on-surface-tertiary"}`}
                      >
                        {endpoint.host}:{endpoint.port}
                      </span>
                      <span className="block text-xs text-on-surface-tertiary">
                        <span className="uppercase">{endpoint.protocol}</span>
                        {" · "}
                        {endpoint.origin === "manual" ? gt("Added by hand") : gt("Discovered")}
                        {!endpoint.enabled && ` · ${gt("Off")}`}
                      </span>
                      {resource && (
                        <span className="block text-xs text-on-surface-faint">
                          {onOpenResource ? (
                            <button
                              type="button"
                              onClick={() => onOpenResource(resource)}
                              className="cursor-pointer text-left hover:underline"
                            >
                              {resource.displayName}
                            </button>
                          ) : (
                            resource.displayName
                          )}
                          {resource.count > 1 &&
                            ` ${gt("and {count} more", { count: resource.count - 1 })}`}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 align-top whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${ENDPOINT_STATUS_BADGE_CLASSES[endpoint.status]}`}
                      >
                        {labels.endpointStatus(endpoint.status)}
                      </span>
                      {probed?.errorClass && (
                        <span className="block text-xs text-on-surface-faint">
                          {labels.probeError(probed.errorClass)}
                        </span>
                      )}
                    </td>
                    <td className={`${CELL} whitespace-nowrap`}>
                      {probed ? formatInstant(probed.checkedAt) : "-"}
                    </td>
                    <td className={`${CELL} whitespace-nowrap`}>{probed?.tlsVersion ?? "-"}</td>
                    <td className={CELL}>
                      <span className="font-mono">{probed?.negotiatedGroup ?? "-"}</span>
                      {probed?.hybridSupported === "yes" && (
                        <span className="block text-on-surface-tertiary">
                          {gt("Accepts a hybrid group")}
                        </span>
                      )}
                      {probed?.hybridSupported === "no" && (
                        <span className="block text-on-surface-tertiary">
                          {gt("Refuses a hybrid group")}
                        </span>
                      )}
                      {probed?.hybridSupported === "unconfirmed" && (
                        <span className="block text-on-surface-tertiary">
                          {gt("Hybrid support not confirmed")}
                        </span>
                      )}
                    </td>
                    <td className={`${CELL} whitespace-nowrap font-mono`}>
                      {certificate
                        ? [certificate.algorithm, certificate.keySize ?? certificate.curve]
                            .filter((part) => part != null)
                            .join(" ")
                        : "-"}
                    </td>
                    <td className={`${CELL} font-mono`} title={kex.join(", ")}>
                      {kex.length === 0 ? (
                        "-"
                      ) : (
                        <>
                          {kex.slice(0, KEX_SHOWN).map((name) => (
                            <span key={name} className="block">
                              {name}
                            </span>
                          ))}
                          {kex.length > KEX_SHOWN && (
                            <span className="block font-sans text-on-surface-faint">
                              {gt("and {count} more", { count: kex.length - KEX_SHOWN })}
                            </span>
                          )}
                        </>
                      )}
                    </td>
                    {hasRowActions && (
                      <td className="px-3 py-2.5 align-top whitespace-nowrap text-right">
                        <span className="inline-flex items-center gap-3">
                          {client.probe && (
                            <button
                              type="button"
                              disabled={
                                busy ||
                                !data.probingEnabled ||
                                !endpoint.enabled ||
                                cooling.includes(endpoint.id)
                              }
                              title={
                                cooling.includes(endpoint.id)
                                  ? gt("Probed just now. Try again in {seconds} seconds.", {
                                      seconds: data.limits.probeNowCooldownSeconds,
                                    })
                                  : undefined
                              }
                              onClick={() => probe(endpoint)}
                              className={ROW_ACTION}
                            >
                              {busy ? gt("Probing…") : gt("Probe now")}
                            </button>
                          )}
                          {client.update && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const update = client.update;
                                if (!update) return;
                                void run(endpoint.id, async () => {
                                  await update(endpoint.id, { enabled: !endpoint.enabled });
                                });
                              }}
                              className={ROW_ACTION}
                            >
                              {endpoint.enabled ? gt("Turn off") : gt("Turn on")}
                            </button>
                          )}
                          {client.update && endpoint.origin === "manual" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setFormError(null);
                                setForm({
                                  id: endpoint.id,
                                  host: endpoint.host,
                                  port: String(endpoint.port),
                                  protocol: endpoint.protocol,
                                });
                              }}
                              className={ROW_ACTION}
                            >
                              {gt("Edit")}
                            </button>
                          )}
                          {client.remove && endpoint.origin === "manual" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const remove = client.remove;
                                if (!remove) return;
                                if (
                                  !window.confirm(
                                    gt("Remove {endpoint} and what its probes saw?", {
                                      endpoint: `${endpoint.host}:${endpoint.port}`,
                                    }),
                                  )
                                )
                                  return;
                                void run(endpoint.id, () => remove(endpoint.id));
                              }}
                              className={ROW_ACTION}
                            >
                              {gt("Remove")}
                            </button>
                          )}
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
