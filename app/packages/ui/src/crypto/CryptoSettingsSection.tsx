import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import {
  CRYPTO_NEW_CLASSICAL_SEVERITIES,
  type CryptoNewClassicalSeverity,
  type CryptoSettings,
  type CryptoSettingsPatch,
} from "@infrawrench/client-core";

import type { CryptoSettingsClient } from "./client.js";
import { errorText } from "./labels.js";

const SELECT =
  "rounded-lg border border-border bg-surface-raised px-2 py-1 text-sm text-on-surface-secondary";

/**
 * The organisation's two settings: whether endpoints are probed at all, and
 * how severe newly introduced classical cryptography is in a review. Each
 * control saves on change. Rendered only for a caller with
 * `org:settings:write`, because the host passes no settings client otherwise.
 */
export function CryptoSettingsSection({
  client,
  onChanged,
}: {
  client: CryptoSettingsClient;
  /** Called after a save, so the panel refreshes what probing affects. */
  onChanged: () => void;
}) {
  const gt = useGT();
  const [settings, setSettings] = useState<CryptoSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client
      .get()
      .then((answer) => {
        if (!cancelled) setSettings(answer);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  async function save(patch: CryptoSettingsPatch): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      setSettings(await client.update(patch));
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  const severityLabel = (severity: CryptoNewClassicalSeverity): string => {
    switch (severity) {
      case "note":
        return gt("Note");
      case "should-fix":
        return gt("Should fix");
      case "must-fix":
        return gt("Must fix");
    }
  };

  return (
    <section className="mb-8">
      <h2 className="mb-2 text-sm font-medium text-on-surface">{gt("Settings")}</h2>
      {error != null && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {error}
        </p>
      )}
      {settings === null && error == null && (
        <p role="status" className="text-sm text-on-surface-faint">
          {gt("Loading…")}
        </p>
      )}
      {settings !== null && (
        <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
          <label className="inline-flex items-center gap-2 text-sm text-on-surface-secondary">
            <input
              type="checkbox"
              checked={settings.probingEnabled}
              disabled={saving}
              onChange={(e) => void save({ probingEnabled: e.target.checked })}
            />
            {gt("Probe endpoints")}
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm text-on-surface-secondary">
            {gt("New RSA or elliptic-curve cryptography in a review is")}
            <select
              value={settings.defaultNewClassicalSeverity}
              disabled={saving}
              onChange={(e) =>
                void save({
                  defaultNewClassicalSeverity: e.target.value as CryptoNewClassicalSeverity,
                })
              }
              className={SELECT}
            >
              {CRYPTO_NEW_CLASSICAL_SEVERITIES.map((severity) => (
                <option key={severity} value={severity}>
                  {severityLabel(severity)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </section>
  );
}
