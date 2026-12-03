import { useGT } from "gt-react";
import type { CryptoDeadlineSet, CryptoTimeline as Timeline } from "@infrawrench/client-core";

import { useDataString } from "../i18n/data-strings.js";
import { formatPublishedDate } from "./labels.js";

const CARD = "flex flex-col gap-2 rounded-xl border border-border p-4";

/** The document a set of dates comes from, as a link out. Always printed with the dates. */
function SourceLink({
  source,
  openExternal,
}: {
  source: CryptoDeadlineSet["source"];
  openExternal: (url: string) => void;
}) {
  const gt = useGT();
  const gtData = useDataString();
  return (
    <p className="mt-auto pt-1 text-xs text-on-surface-faint">
      {gt("Source:")}{" "}
      <button
        type="button"
        onClick={() => openExternal(source.url)}
        className="cursor-pointer text-left underline hover:text-on-surface-secondary"
      >
        {gtData(source.name)}
      </button>
      {", "}
      {gtData(source.title)}
      {" ("}
      {formatPublishedDate(source.published)}
      {")"}
    </p>
  );
}

function DeadlineCard({
  set,
  openExternal,
}: {
  set: CryptoDeadlineSet;
  openExternal: (url: string) => void;
}) {
  const gtData = useDataString();
  return (
    <div className={CARD}>
      <h3 className="text-sm font-medium text-on-surface">{gtData(set.scope)}</h3>
      <ul className="flex flex-col gap-1 text-sm text-on-surface-secondary">
        {set.milestones.map((milestone) => (
          <li key={`${milestone.date}:${milestone.action}`} className="flex gap-3">
            <span className="w-28 shrink-0 tabular-nums text-on-surface">
              {formatPublishedDate(milestone.date)}
            </span>
            <span>{gtData(milestone.action)}</span>
          </li>
        ))}
      </ul>
      <SourceLink source={set.source} openExternal={openExternal} />
    </div>
  );
}

/**
 * The published deadlines: NIST IR 8547's two dates, the US federal dates it
 * cites and CNSA 2.0, each with the document it comes from. The dates are the
 * server's (client-core's constants), never restated here.
 */
export function CryptoTimeline({
  timeline,
  openExternal,
}: {
  timeline: Timeline;
  openExternal: (url: string) => void;
}) {
  const gt = useGT();
  const gtData = useDataString();
  const { nist } = timeline;
  return (
    <section className="mb-8">
      <h2 className="mb-2 text-sm font-medium text-on-surface">{gt("Timeline")}</h2>
      <div className="grid gap-3 lg:grid-cols-3">
        <div className={CARD}>
          <h3 className="text-sm font-medium text-on-surface">
            {gt("RSA and elliptic-curve cryptography")}
          </h3>
          <ul className="flex flex-col gap-1 text-sm text-on-surface-secondary">
            {nist.milestones.map((milestone) => (
              <li key={`${milestone.year}:${milestone.action}`} className="flex gap-3">
                <span className="w-28 shrink-0 text-on-surface">
                  {milestone.action === "deprecated"
                    ? gt("Deprecated after {year}", { year: String(milestone.year) })
                    : gt("Disallowed after {year}", { year: String(milestone.year) })}
                </span>
                <span className="text-xs text-on-surface-tertiary">{gtData(milestone.scope)}</span>
              </li>
            ))}
          </ul>
          <SourceLink source={nist.source} openExternal={openExternal} />
        </div>
        <DeadlineCard set={timeline.usFederal} openExternal={openExternal} />
        <DeadlineCard set={timeline.cnsa} openExternal={openExternal} />
      </div>
    </section>
  );
}
