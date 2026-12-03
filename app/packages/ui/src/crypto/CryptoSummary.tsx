import { useGT } from "gt-react";
import {
  QUANTUM_STATUSES,
  type CryptoEndpointStatus,
  type CryptoPriority,
  type CryptoSummaryResponse,
} from "@infrawrench/client-core";

import { ENDPOINT_STATUS_BADGE_CLASSES, STATUS_BADGE_CLASSES, useCryptoLabels } from "./labels.js";

const PRIORITIES: readonly CryptoPriority[] = [1, 2, 3, 4];
const ENDPOINT_STATUSES: readonly CryptoEndpointStatus[] = [
  "vulnerable",
  "unknown",
  "hybrid",
  "pq",
  "unreachable",
  "not-probed",
];

const CHIP = "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium";
const ROW_LABEL = "w-20 shrink-0 text-xs text-on-surface-faint";

/**
 * The counts: by status, by priority, and the endpoints by what their last
 * probe found. Every status has a chip even at zero, `unknown` included: an
 * asset that could not be read is counted as that and never as fine.
 */
export function CryptoSummary({
  summary,
  showEndpoints,
}: {
  summary: CryptoSummaryResponse;
  /** False where the host has no endpoints (desktop local mode). */
  showEndpoints: boolean;
}) {
  const gt = useGT();
  const labels = useCryptoLabels();
  const { counts } = summary;
  return (
    <section aria-label={gt("Summary")} className="mb-6 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className={ROW_LABEL}>{gt("Status")}</span>
        {QUANTUM_STATUSES.map((status) => (
          <span key={status} className={`${CHIP} ${STATUS_BADGE_CLASSES[status]}`}>
            <span className="tabular-nums">{counts.byStatus[status]}</span>
            {labels.status(status)}
          </span>
        ))}
        {summary.dismissedCount > 0 && (
          <span className={`${CHIP} border border-border text-on-surface-tertiary`}>
            <span className="tabular-nums">{summary.dismissedCount}</span>
            {gt("Dismissed")}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={ROW_LABEL}>{gt("Priority")}</span>
        {PRIORITIES.map((priority) => (
          <span key={priority} className={`${CHIP} border border-border text-on-surface-secondary`}>
            <span className="tabular-nums">{counts.byPriority[priority]}</span>
            {gt("{priority}: {label}", { priority, label: labels.priority(priority) })}
          </span>
        ))}
      </div>
      {showEndpoints && summary.endpoints.total > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className={ROW_LABEL}>{gt("Endpoints")}</span>
          {ENDPOINT_STATUSES.map((status) => (
            <span key={status} className={`${CHIP} ${ENDPOINT_STATUS_BADGE_CLASSES[status]}`}>
              <span className="tabular-nums">{summary.endpoints.byStatus[status]}</span>
              {labels.endpointStatus(status)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
