import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useGT } from "gt-react";
import type {
  CryptoForgeLink,
  CryptoInventorySource,
  CryptoSummaryResponse,
} from "@infrawrench/client-core";

import { downloadBlob } from "../delivery/download.js";
import { SECONDARY_BUTTON } from "../settings/styles.js";
import { RESOURCES_CHANGED_EVENT } from "../utils.js";
import type { CryptoClient, CryptoResourceRef } from "./client.js";
import { CryptoAssetList } from "./CryptoAssetList.js";
import { CryptoEndpoints } from "./CryptoEndpoints.js";
import { CryptoSettingsSection } from "./CryptoSettingsSection.js";
import { CryptoSummary } from "./CryptoSummary.js";
import { CryptoTimeline } from "./CryptoTimeline.js";
import { errorText } from "./labels.js";

export interface CryptoPanelProps {
  /** The host's transport. What it leaves out, the panel does not offer. */
  client: CryptoClient;
  /** Open a link outside the app (a source document, the forge). */
  openExternal: (url: string) => void;
  /** Jump to a resource's detail view. Omitted, names are plain text. */
  onOpenResource?: ((resource: CryptoResourceRef) => void) | undefined;
  /**
   * The GitHub repositories section, rendered between the held keys and the
   * forge link. Nothing is drawn until a host passes it.
   */
  githubRepositories?: ReactNode;
}

/** Stable arrays: `CryptoAssetList` refetches when its `sources` identity changes. */
const INFRASTRUCTURE_SOURCES: readonly CryptoInventorySource[] = ["infrastructure", "endpoint"];
const ENDPOINTLESS_SOURCES: readonly CryptoInventorySource[] = ["infrastructure"];
const HELD_KEY_SOURCES: readonly CryptoInventorySource[] = ["held-key"];

/** The host a link goes to, for its label; the whole link when it does not parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const CBOM_FILE_NAME = "cbom.cdx.json";
const CBOM_MEDIA_TYPE = "application/vnd.cyclonedx+json";

/**
 * Quantum readiness: where an organisation uses RSA and elliptic-curve
 * cryptography, most urgent first. Shared by the web and desktop tabs.
 *
 * Each section loads on its own, so one failing never blanks another, and a
 * failed refresh leaves what is drawn in place under a message. The panel
 * refetches when resources change and after its own writes; nothing here
 * polls, because the inventory is computed from synced state.
 */
export function CryptoPanel({
  client,
  openExternal,
  onOpenResource,
  githubRepositories,
}: CryptoPanelProps) {
  const gt = useGT();
  const [summary, setSummary] = useState<CryptoSummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forge, setForge] = useState<CryptoForgeLink | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    window.addEventListener(RESOURCES_CHANGED_EVENT, reload);
    return () => window.removeEventListener(RESOURCES_CHANGED_EVENT, reload);
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    client
      .summary()
      .then((answer) => {
        if (cancelled) return;
        setSummary(answer);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [client, reloadKey]);

  const loadForge = client.forge;
  useEffect(() => {
    if (!loadForge) return;
    let cancelled = false;
    loadForge()
      .then((answer) => {
        if (!cancelled) setForge(answer);
      })
      .catch(() => {
        // The link is an extra: without it the section is simply not shown.
      });
    return () => {
      cancelled = true;
    };
  }, [loadForge]);

  async function exportCbom(): Promise<void> {
    setExporting(true);
    setExportError(null);
    try {
      const body = await client.cbom();
      downloadBlob(new Blob([body], { type: CBOM_MEDIA_TYPE }), CBOM_FILE_NAME);
    } catch (e) {
      setExportError(errorText(e));
    } finally {
      setExporting(false);
    }
  }

  const hasEndpoints = client.endpoints !== undefined;

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{gt("Quantum readiness")}</h1>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void exportCbom()}
          className={SECONDARY_BUTTON}
        >
          {exporting ? gt("Exporting…") : gt("Download CBOM")}
        </button>
      </div>

      {exportError != null && (
        <p role="alert" className="mb-4 text-xs text-danger">
          {gt("Couldn't export the CBOM: {error}", { error: exportError })}
        </p>
      )}
      {error != null && (
        <p role="alert" className="mb-4 text-sm text-danger">
          {summary === null
            ? gt("Couldn't load the inventory: {error}", { error })
            : gt("Couldn't refresh; showing the last loaded counts. {error}", { error })}{" "}
          <button type="button" onClick={reload} className="underline">
            {gt("Retry")}
          </button>
        </p>
      )}
      {summary === null && error == null && (
        <p role="status" className="mb-4 text-sm text-on-surface-faint">
          {gt("Reading synced resources…")}
        </p>
      )}

      {summary !== null && (
        <>
          <CryptoSummary summary={summary} showEndpoints={hasEndpoints} />
          <CryptoTimeline timeline={summary.timeline} openExternal={openExternal} />
        </>
      )}

      <CryptoAssetList
        client={client}
        title={gt("Infrastructure assets")}
        sources={hasEndpoints ? INFRASTRUCTURE_SOURCES : ENDPOINTLESS_SOURCES}
        accountFilter
        reloadKey={reloadKey}
        onChanged={reload}
        onOpenResource={onOpenResource}
        emptyText={gt("No public-key cryptography was found on synced resources.")}
      />

      {client.endpoints && (
        <CryptoEndpoints
          client={client.endpoints}
          reloadKey={reloadKey}
          onChanged={reload}
          onOpenResource={onOpenResource}
        />
      )}

      <CryptoAssetList
        client={client}
        title={gt("Held keys")}
        sources={HELD_KEY_SOURCES}
        reloadKey={reloadKey}
        onChanged={reload}
        emptyText={gt("No held keys.")}
      />

      {githubRepositories}

      {forge?.connected && (
        <section className="mb-8">
          <h2 className="mb-2 text-sm font-medium text-on-surface">{gt("Repositories")}</h2>
          {forge.url ? (
            <button
              type="button"
              onClick={() => {
                if (forge.url) openExternal(forge.url);
              }}
              className={SECONDARY_BUTTON}
            >
              {gt("Open Cryptography on {host}", { host: hostOf(forge.url) })}
            </button>
          ) : (
            <p className="text-sm text-on-surface-faint">
              {gt("Your role cannot read the organization's repositories.")}
            </p>
          )}
        </section>
      )}

      {client.settings && <CryptoSettingsSection client={client.settings} onChanged={reload} />}
    </div>
  );
}
