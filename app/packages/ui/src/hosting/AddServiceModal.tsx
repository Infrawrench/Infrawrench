import { useId, useState } from "react";
import { T, useGT } from "gt-react";
import {
  HOSTING_SERVICE_SHAPES,
  type HostingService,
  type HostingServiceShape,
} from "@infrawrench/client-core";
import { Modal } from "../components/Modal.js";
import { useProjectScope } from "./context.js";
import { Glyph } from "./icons.js";
import {
  ErrorLine,
  INPUT,
  LABEL,
  PRIMARY,
  SECONDARY,
  SELECT,
  errorText,
  useHostingLabels,
} from "./parts.js";

/** A new service: a name, a directory of the repository, a shape and where it runs. */
export function AddServiceModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (service: HostingService) => void;
}) {
  const gt = useGT();
  const labels = useHostingLabels();
  const { client, projectId, placements, reload } = useProjectScope();
  const ids = { name: useId(), path: useId(), shape: useId(), placement: useId() };
  const [name, setName] = useState("");
  const [path, setPath] = useState(".");
  const [shape, setShape] = useState<HostingServiceShape>("request");
  const [placementKey, setPlacementKey] = useState("infrawrench");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!name) return;
    setSaving(true);
    setError(null);
    try {
      const placement = placements?.find((p) => p.key === placementKey)?.placement ?? {
        kind: "infrawrench" as const,
      };
      const service = await client.createService(projectId, {
        name,
        shape,
        build: { path: path.trim() || "." },
        placement,
      });
      await reload();
      onCreated(service);
    } catch (e) {
      setError(errorText(e, gt("Could not add the service.")));
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} ariaLabel={gt("Add a service")}>
      <form
        className="w-[min(30rem,92vw)] rounded-xl border border-border bg-surface-raised p-5 shadow-xl"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-on-surface">{gt("Add a service")}</h2>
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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={ids.name} className={LABEL}>
                {gt("Name")}
              </label>
              <input
                id={ids.name}
                className={INPUT}
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
                placeholder="web"
              />
            </div>
            <div>
              <label htmlFor={ids.path} className={LABEL}>
                {gt("Directory")}
              </label>
              <input
                id={ids.path}
                className={`${INPUT} font-mono`}
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={ids.shape} className={LABEL}>
                {gt("Shape")}
              </label>
              <select
                id={ids.shape}
                className={SELECT}
                value={shape}
                onChange={(e) => setShape(e.target.value as HostingServiceShape)}
              >
                {HOSTING_SERVICE_SHAPES.map((s) => (
                  <option key={s} value={s}>
                    {labels.shape[s]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={ids.placement} className={LABEL}>
                {gt("Runs on")}
              </label>
              <select
                id={ids.placement}
                className={SELECT}
                value={placementKey}
                onChange={(e) => setPlacementKey(e.target.value)}
              >
                {(placements ?? []).some((p) => p.key === "infrawrench") ? null : (
                  <option value="infrawrench">{gt("Infrawrench")}</option>
                )}
                {placements?.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <ErrorLine message={error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>
            <T>Cancel</T>
          </button>
          <button type="submit" className={PRIMARY} disabled={saving || !name}>
            {saving ? gt("Adding...") : gt("Add service")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
