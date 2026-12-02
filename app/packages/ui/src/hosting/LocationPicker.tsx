import { useId } from "react";
import { useGT } from "gt-react";
import type { HostingJurisdiction, HostingLocation } from "@infrawrench/client-core";
import type { HostingLocationCatalog } from "./client.js";
import { LABEL, SELECT, useHostingLabels } from "./parts.js";

function encode(location: HostingLocation | null): string {
  if (!location) return "";
  return location.kind === "metro" ? `metro:${location.metro}` : `area:${location.area}`;
}

/**
 * A location: one picker over areas and metros, and the jurisdiction beside
 * it. Picking an area suggests its jurisdiction; the team keeps it, picks
 * another, or none.
 */
export function LocationPicker({
  catalog,
  value,
  onChange,
  inheritLabel,
  disabled,
}: {
  catalog: HostingLocationCatalog | null;
  value: HostingLocation | null;
  onChange: (next: HostingLocation | null) => void;
  /** When set, an empty choice with this label stands for "follow the environment". */
  inheritLabel?: string | undefined;
  disabled?: boolean | undefined;
}) {
  const gt = useGT();
  const labels = useHostingLabels();
  const placeId = useId();
  const jurisdictionId = useId();
  const area =
    value?.kind === "area" ? (catalog?.areas.find((a) => a.id === value.area) ?? null) : null;
  const jurisdictions = catalog?.jurisdictions ?? [];

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div>
        <label htmlFor={placeId} className={LABEL}>
          {gt("Location")}
        </label>
        <select
          id={placeId}
          className={SELECT}
          disabled={disabled || !catalog}
          value={encode(value)}
          onChange={(e) => {
            const raw = e.target.value;
            if (!raw) {
              onChange(null);
              return;
            }
            const [kind, id] = [raw.slice(0, raw.indexOf(":")), raw.slice(raw.indexOf(":") + 1)];
            if (kind === "area") {
              const next = catalog?.areas.find((a) => a.id === id);
              onChange({
                kind: "area",
                area: id,
                // An area suggests its jurisdiction; a choice already made stays.
                jurisdiction: value?.jurisdiction ?? next?.suggestedJurisdiction ?? null,
              });
            } else {
              onChange({ kind: "metro", metro: id, jurisdiction: value?.jurisdiction ?? null });
            }
          }}
        >
          {inheritLabel !== undefined ? <option value="">{inheritLabel}</option> : null}
          {!catalog ? <option value={encode(value)}>{gt("Loading...")}</option> : null}
          {catalog && catalog.areas.length > 0 ? (
            <optgroup label={gt("Areas")}>
              {catalog.areas.map((a) => (
                <option key={a.id} value={`area:${a.id}`}>
                  {a.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          {catalog && catalog.metros.length > 0 ? (
            <optgroup label={gt("Cities")}>
              {catalog.metros
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((m) => (
                  <option key={m.id} value={`metro:${m.id}`}>
                    {m.name} ({m.country})
                  </option>
                ))}
            </optgroup>
          ) : null}
        </select>
      </div>
      <div>
        <label htmlFor={jurisdictionId} className={LABEL}>
          {gt("Jurisdiction")}
        </label>
        <select
          id={jurisdictionId}
          className={SELECT}
          disabled={disabled || !value}
          value={value?.jurisdiction ?? ""}
          onChange={(e) => {
            if (!value) return;
            const next = (e.target.value || null) as HostingJurisdiction | null;
            onChange({ ...value, jurisdiction: next });
          }}
        >
          <option value="">{gt("None")}</option>
          {jurisdictions.map((j) => (
            <option key={j} value={j}>
              {labels.jurisdiction[j]}
              {area?.suggestedJurisdiction === j ? ` (${gt("suggested")})` : ""}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** A location in a few words, from the catalog: `London (UK)`, `Western Europe`. */
export function describeLocation(
  location: HostingLocation | null | undefined,
  catalog: HostingLocationCatalog | null,
): string {
  if (!location) return "";
  const name =
    location.kind === "metro"
      ? (catalog?.metros.find((m) => m.id === location.metro)?.name ?? location.metro)
      : (catalog?.areas.find((a) => a.id === location.area)?.name ?? location.area);
  return location.jurisdiction ? `${name} (${location.jurisdiction})` : name;
}
