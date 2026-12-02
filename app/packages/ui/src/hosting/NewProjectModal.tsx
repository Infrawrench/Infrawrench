import { useEffect, useId, useMemo, useState } from "react";
import { T, useGT } from "gt-react";
import type { GitForgeRepository, HostingLocation } from "@infrawrench/client-core";
import { Modal } from "../components/Modal.js";
import type { HostingClient, HostingLocationCatalog, HostingProjectDetail } from "./client.js";
import { LocationPicker } from "./LocationPicker.js";
import { Glyph } from "./icons.js";
import { ErrorLine, INPUT, LABEL, PRIMARY, SECONDARY, SELECT, errorText } from "./parts.js";

/** The first metro of the catalog's first area's anchor: a sensible place to start. */
function defaultLocation(catalog: HostingLocationCatalog | null): HostingLocation | null {
  if (!catalog) return null;
  const area = catalog.areas[0];
  if (area) return { kind: "area", area: area.id, jurisdiction: area.suggestedJurisdiction };
  const metro = catalog.metros[0];
  return metro ? { kind: "metro", metro: metro.id, jurisdiction: null } : null;
}

export function NewProjectModal({
  client,
  catalog,
  onClose,
  onCreated,
}: {
  client: HostingClient;
  catalog: HostingLocationCatalog | null;
  onClose: () => void;
  onCreated: (detail: HostingProjectDetail) => void;
}) {
  const gt = useGT();
  const nameId = useId();
  const repoId = useId();
  const branchId = useId();
  const [name, setName] = useState("");
  const [repository, setRepository] = useState("");
  const [branch, setBranch] = useState("main");
  const [branchTouched, setBranchTouched] = useState(false);
  const [location, setLocation] = useState<HostingLocation | null>(() => defaultLocation(catalog));
  const [repos, setRepos] = useState<GitForgeRepository[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!location && catalog) setLocation(defaultLocation(catalog));
  }, [catalog, location]);

  useEffect(() => {
    if (!client.listRepositories) return;
    let cancelled = false;
    client.listRepositories().then(
      (list) => !cancelled && setRepos(list.filter((r) => !r.archived)),
      // No forge access: the field stays free text.
      () => !cancelled && setRepos(null),
    );
    return () => {
      cancelled = true;
    };
  }, [client]);

  const selectedRepo = useMemo(
    () => repos?.find((r) => r.fullName === repository) ?? null,
    [repos, repository],
  );
  useEffect(() => {
    // Follow the repository's default branch until the team types one.
    if (selectedRepo && !branchTouched) setBranch(selectedRepo.defaultBranch);
  }, [selectedRepo, branchTouched]);

  const submit = async () => {
    if (!name.trim() || !location) return;
    setSaving(true);
    setError(null);
    try {
      const detail = await client.createProject({
        name: name.trim(),
        repository: repository.trim() || null,
        productionBranch: branch.trim() || "main",
        location,
      });
      onCreated(detail);
    } catch (e) {
      setError(errorText(e, gt("Could not create the project.")));
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} ariaLabel={gt("New project")}>
      <form
        className="w-[min(32rem,92vw)] rounded-xl border border-border bg-surface-raised p-5 shadow-xl"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-on-surface">{gt("New project")}</h2>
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
          <div>
            <label htmlFor={nameId} className={LABEL}>
              {gt("Name")}
            </label>
            <input
              id={nameId}
              className={INPUT}
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              placeholder="shop"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div>
              <label htmlFor={repoId} className={LABEL}>
                {gt("Repository")}
              </label>
              {repos && repos.length > 0 ? (
                <select
                  id={repoId}
                  className={SELECT}
                  value={repository}
                  onChange={(e) => setRepository(e.target.value)}
                >
                  <option value="">{gt("None yet")}</option>
                  {repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={repoId}
                  className={INPUT}
                  value={repository}
                  onChange={(e) => setRepository(e.target.value)}
                  // i18n-ignore: repository path syntax
                  placeholder="team/shop"
                />
              )}
            </div>
            <div>
              <label htmlFor={branchId} className={LABEL}>
                {gt("Production branch")}
              </label>
              <input
                id={branchId}
                className={INPUT}
                value={branch}
                onChange={(e) => {
                  setBranch(e.target.value);
                  setBranchTouched(true);
                }}
              />
            </div>
          </div>
          <LocationPicker catalog={catalog} value={location} onChange={setLocation} />
          <ErrorLine message={error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>
            <T>Cancel</T>
          </button>
          <button type="submit" className={PRIMARY} disabled={saving || !name.trim() || !location}>
            {saving ? gt("Creating...") : gt("Create project")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
