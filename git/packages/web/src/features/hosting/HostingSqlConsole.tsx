/**
 * Built-in SQL Console rendered inside Repository Settings > Hosting when the
 * repository's Neon database is managed (NOT ejected).
 *
 * Supports switching between Production and active preview DB branches,
 * inspecting table/column schemas, running parameterized/read-only queries over
 * Neon's HTTP `/sql` endpoint, and copying/exporting results as CSV or JSON.
 */
import { useState, type KeyboardEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  HostingBranchPreviewView,
  HostingDatabaseView,
  HostingSqlQueryResult,
  RepoRef,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { queries } from "../../api/queries";
import { Button } from "../../components/Button";
import { Checkbox, Select } from "../../components/forms";
import { Icon } from "../../components/icons";
import { InlineError } from "../../components/states";

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function toCsv(result: HostingSqlQueryResult): string {
  const cols = result.fields.map((f) => f.name);
  const esc = (v: unknown) => {
    const s = formatCell(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...result.rows.map((row) => cols.map((c) => esc(row[c])).join(","))].join(
    "\n",
  );
}

export function HostingSqlConsole({
  repo,
  database,
  branches,
}: {
  repo: RepoRef;
  database: HostingDatabaseView;
  branches: ReadonlyArray<HostingBranchPreviewView>;
}) {
  const [branchName, setBranchName] = useState<string>("");
  const [query, setQuery] = useState<string>("SELECT now() AS server_time, current_database();");
  const [readOnly, setReadOnly] = useState<boolean>(true);
  const [history, setHistory] = useState<string[]>([]);
  const [copied, setCopied] = useState<string | null>(null);

  const schemaQuery = useQuery(
    queries.hosting.sqlSchema({
      params: repo,
      query: {
        databaseId: database.id,
        ...(branchName ? { branchName } : {}),
      },
    }),
  );

  const runQuery = useMutation({
    mutationFn: (sqlText: string) =>
      api.hosting.sqlQuery({
        params: repo,
        payload: {
          databaseId: database.id,
          ...(branchName ? { branchName } : {}),
          query: sqlText,
          readOnly,
        },
      }),
    onSuccess: (_res, sqlText) => {
      setHistory((prev) => [sqlText, ...prev.filter((q) => q !== sqlText)].slice(0, 12));
    },
  });

  const execute = () => {
    if (!query.trim() || runQuery.isPending) return;
    runQuery.mutate(query);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      execute();
    }
  };

  const result = runQuery.data;

  return (
    <div className="space-y-3 rounded border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <Icon name="terminal" size={14} className="text-on-surface-muted" />
          <div>
            <h3 className="text-sm font-medium text-on-surface">SQL Console ({database.name})</h3>
            <p className="text-xs text-on-surface-muted">
              Managed Neon database over HTTPS. Available while database hosting is managed by
              Ombud.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Database branch"
            value={branchName}
            onChange={(e) => setBranchName(e.target.value)}
            className="h-7 text-xs"
          >
            <option value="">Production (default branch)</option>
            {branches
              .filter((b) => b.neonBranchId !== null)
              .map((b) => (
                <option key={b.id} value={b.branchName}>
                  Preview: {b.branchName}
                </option>
              ))}
          </Select>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void schemaQuery.refetch()}
            busy={schemaQuery.isFetching}
          >
            <Icon name="refresh" size={12} />
            Schema
          </Button>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[14rem_minmax(0,1fr)]">
        {/* Table / column browser */}
        <aside className="max-h-72 overflow-y-auto rounded border border-border bg-surface-inset/40 p-2 text-xs">
          <div className="mb-1.5 flex items-center justify-between px-1 font-medium text-on-surface-muted">
            <span>Tables</span>
            <span>{schemaQuery.data?.tables.length ?? 0}</span>
          </div>
          {schemaQuery.isLoading ? (
            <p className="px-1 text-on-surface-muted">Loading schema...</p>
          ) : schemaQuery.error ? (
            <p className="px-1 text-on-surface-muted">Schema unavailable until DB is live.</p>
          ) : (schemaQuery.data?.tables.length ?? 0) === 0 ? (
            <p className="px-1 text-on-surface-muted">No user tables yet.</p>
          ) : (
            <ul className="space-y-1">
              {schemaQuery.data!.tables.map((t) => (
                <li key={`${t.schema}.${t.name}`}>
                  <button
                    type="button"
                    className="w-full rounded px-1.5 py-1 text-left hover:bg-surface-sunken"
                    onClick={() => {
                      const q = `SELECT * FROM "${t.schema}"."${t.name}" LIMIT 50;`;
                      setQuery(q);
                      runQuery.mutate(q);
                    }}
                  >
                    <div className="flex items-center justify-between gap-1 font-mono text-on-surface">
                      <span className="truncate">{t.name}</span>
                      <span className="text-[11px] text-on-surface-muted">~{t.estimatedRows}</span>
                    </div>
                    <div className="truncate text-[11px] text-on-surface-muted">
                      {t.columns.map((c) => c.name).join(", ")}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {/* Query editor + result viewer */}
        <div className="min-w-0 space-y-2.5">
          <textarea
            aria-label="SQL query"
            rows={5}
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            className="w-full rounded border border-border bg-surface-inset px-3 py-2 font-mono text-xs text-on-surface focus:border-accent focus:outline-none"
            placeholder="SELECT * FROM users LIMIT 25;"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Checkbox
              label="Read-only mode (block INSERT/UPDATE/DELETE/DDL)"
              checked={readOnly}
              onChange={(e) => setReadOnly(e.target.checked)}
            />
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-on-surface-muted">Cmd/Ctrl+Enter</span>
              <Button
                type="button"
                variant="primary"
                size="sm"
                busy={runQuery.isPending}
                onClick={execute}
              >
                Run query
              </Button>
            </div>
          </div>

          <InlineError error={runQuery.error} />

          {result ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-on-surface-muted">
                <span>
                  <strong className="text-on-surface">{result.command}</strong> &middot;{" "}
                  {result.rowCount} row{result.rowCount === 1 ? "" : "s"} &middot;{" "}
                  {result.durationMs} ms
                  {result.truncated ? " (showing first 500)" : ""}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void navigator.clipboard.writeText(toCsv(result));
                      setCopied("csv");
                      setTimeout(() => setCopied(null), 1500);
                    }}
                  >
                    {copied === "csv" ? "Copied CSV" : "Copy CSV"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void navigator.clipboard.writeText(JSON.stringify(result.rows, null, 2));
                      setCopied("json");
                      setTimeout(() => setCopied(null), 1500);
                    }}
                  >
                    {copied === "json" ? "Copied JSON" : "Copy JSON"}
                  </Button>
                </div>
              </div>

              {result.fields.length > 0 ? (
                <div className="max-h-72 overflow-auto rounded border border-border">
                  <table className="w-full border-collapse text-left font-mono text-xs">
                    <thead className="sticky top-0 bg-surface-inset text-on-surface-muted">
                      <tr>
                        {result.fields.map((f) => (
                          <th
                            key={f.name}
                            className="border-b border-border px-2.5 py-1.5 font-medium"
                          >
                            {f.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, idx) => (
                        <tr key={idx} className="border-b border-border/60 last:border-0">
                          {result.fields.map((f) => (
                            <td
                              key={f.name}
                              className="max-w-xs truncate px-2.5 py-1.5 text-on-surface"
                            >
                              {row[f.name] === null || row[f.name] === undefined ? (
                                <span className="italic text-on-surface-muted">NULL</span>
                              ) : (
                                formatCell(row[f.name])
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}

          {history.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-on-surface-muted">
              <span>Recent:</span>
              {history.slice(0, 4).map((q, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setQuery(q)}
                  className="max-w-[14rem] truncate rounded border border-border px-1.5 py-0.5 font-mono hover:bg-surface-sunken"
                >
                  {q}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
