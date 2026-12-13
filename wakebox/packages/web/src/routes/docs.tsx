import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { WakeboxLogo } from "../components/WakeboxLogo";

interface OpenApiParameter {
  readonly name: string;
  readonly in: string;
  readonly required?: boolean;
  readonly description?: string;
  readonly schema?: JsonSchemaNode;
}

interface JsonSchemaNode {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly format?: string;
  readonly description?: string;
  readonly properties?: Record<string, JsonSchemaNode>;
  readonly required?: readonly string[];
  readonly items?: JsonSchemaNode;
  readonly anyOf?: readonly JsonSchemaNode[];
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly allOf?: readonly JsonSchemaNode[];
  readonly additionalProperties?: boolean | JsonSchemaNode;
}

interface OpenApiMediaType {
  readonly schema?: JsonSchemaNode;
}

interface OpenApiOperation {
  readonly operationId?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: {
    readonly required?: boolean;
    readonly content?: Record<string, OpenApiMediaType>;
  };
  readonly responses?: Record<
    string,
    {
      readonly description?: string;
      readonly content?: Record<string, OpenApiMediaType>;
    }
  >;
}

interface OpenApiDocument {
  readonly openapi: string;
  readonly info: {
    readonly title: string;
    readonly version: string;
    readonly description?: string;
  };
  readonly servers?: ReadonlyArray<{ readonly url: string; readonly description?: string }>;
  readonly paths: Record<string, Record<string, OpenApiOperation>>;
  readonly components?: {
    readonly schemas?: Record<string, JsonSchemaNode>;
  };
}

interface FlattenedEndpoint {
  readonly anchor: string;
  readonly method: string;
  readonly path: string;
  readonly tag: string;
  readonly operation: OpenApiOperation;
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;

function methodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "text-sky-600 dark:text-sky-400";
    case "POST":
      return "text-emerald-600 dark:text-emerald-400";
    case "PATCH":
    case "PUT":
      return "text-amber-600 dark:text-amber-300";
    case "DELETE":
      return "text-rose-600 dark:text-rose-400";
    default:
      return "text-on-surface-secondary";
  }
}

function makeEndpointAnchor(method: string, path: string): string {
  return `${method.toLowerCase()}-${path.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}`;
}

function resolveSchema(
  node: JsonSchemaNode | undefined,
  schemas: Record<string, JsonSchemaNode>,
  depth = 0,
): unknown {
  if (!node) return "unknown";
  if (depth > 5) return "object";

  if (node.$ref) {
    const name = node.$ref.replace(/^#\/components\/schemas\//, "");
    const target = schemas[name];
    if (!target) return name;
    return resolveSchema(target, schemas, depth + 1);
  }

  if (node.const !== undefined) return JSON.stringify(node.const);
  if (node.enum) return node.enum.map((v) => JSON.stringify(v)).join(" | ");

  if (node.anyOf || node.oneOf) {
    const variants = (node.anyOf ?? node.oneOf ?? []).map((v) =>
      resolveSchema(v, schemas, depth + 1),
    );
    const allStrings = variants.every((v) => typeof v === "string");
    return allStrings ? variants.join(" | ") : variants;
  }

  if (node.allOf) {
    const merged: Record<string, unknown> = {};
    for (const part of node.allOf) {
      const resolved = resolveSchema(part, schemas, depth + 1);
      if (resolved && typeof resolved === "object" && !Array.isArray(resolved)) {
        Object.assign(merged, resolved);
      }
    }
    return Object.keys(merged).length > 0 ? merged : "object";
  }

  if (node.properties) {
    const req = new Set(node.required ?? []);
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(node.properties)) {
      const label = req.has(key) ? key : `${key}?`;
      out[label] = resolveSchema(prop, schemas, depth + 1);
    }
    return out;
  }

  if (node.type === "array" || node.items) {
    return [resolveSchema(node.items, schemas, depth + 1)];
  }

  if (
    node.type === "object" &&
    node.additionalProperties &&
    typeof node.additionalProperties === "object"
  ) {
    return { "<key>": resolveSchema(node.additionalProperties, schemas, depth + 1) };
  }

  if (Array.isArray(node.type)) return node.type.join(" | ");
  return node.type ?? "unknown";
}

function summarizeType(
  node: JsonSchemaNode | undefined,
  schemas: Record<string, JsonSchemaNode>,
): string {
  const resolved = resolveSchema(node, schemas);
  if (typeof resolved === "string") return resolved;
  return JSON.stringify(resolved);
}

function buildCurlExample(ep: FlattenedEndpoint, baseUrl: string): string {
  const method = ep.method.toUpperCase();
  const samplePath = ep.path.replace(/\{([^}]+)\}/g, (_m, p) => `<${p}>`);
  const hasBody = Boolean(ep.operation.requestBody?.content?.["application/json"]);
  const lines = [
    `curl -X ${method} "${baseUrl}${samplePath}" \\`,
    `  -H "Authorization: Bearer $WAKEBOX_API_KEY"`,
  ];
  if (hasBody) {
    lines[lines.length - 1] += " \\";
    lines.push(`  -H "Content-Type: application/json" \\`);
    lines.push(`  -d '{}'`);
  }
  return lines.join("\n");
}

function ApiSpecPage() {
  const [spec, setSpec] = useState<OpenApiDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activeTag, setActiveTag] = useState<string>("all");
  const [expandedAnchors, setExpandedAnchors] = useState<ReadonlySet<string>>(() => new Set());
  const [copiedAnchor, setCopiedAnchor] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/v1/openapi.json", { headers: { accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load OpenAPI spec (${res.status})`);
        return (await res.json()) as OpenApiDocument;
      })
      .then((doc) => {
        if (!cancelled) setSpec(doc);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load API spec");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const endpoints = useMemo<readonly FlattenedEndpoint[]>(() => {
    if (!spec) return [];
    const list: FlattenedEndpoint[] = [];
    for (const [path, pathItem] of Object.entries(spec.paths)) {
      for (const method of HTTP_METHODS) {
        const op = pathItem[method];
        if (!op) continue;
        list.push({
          anchor: makeEndpointAnchor(method, path),
          method: method.toUpperCase(),
          path,
          tag: op.tags?.[0] ?? "General",
          operation: op,
        });
      }
    }
    return list;
  }, [spec]);

  // Expand and scroll to deep-linked anchor on load.
  useEffect(() => {
    if (endpoints.length === 0) return;
    const hash = window.location.hash.replace(/^#/, "");
    if (!hash) return;
    const match = endpoints.find((e) => e.anchor === hash);
    if (!match) return;
    setExpandedAnchors((prev) => {
      const next = new Set(prev);
      next.add(match.anchor);
      return next;
    });
    window.setTimeout(() => {
      document.getElementById(match.anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  }, [endpoints]);

  const tags = useMemo(() => {
    const seen = new Set<string>();
    for (const ep of endpoints) seen.add(ep.tag);
    return Array.from(seen);
  }, [endpoints]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return endpoints.filter((ep) => {
      if (activeTag !== "all" && ep.tag !== activeTag) return false;
      if (!q) return true;
      return (
        ep.path.toLowerCase().includes(q) ||
        ep.method.toLowerCase().includes(q) ||
        (ep.operation.summary ?? "").toLowerCase().includes(q) ||
        (ep.operation.operationId ?? "").toLowerCase().includes(q) ||
        ep.tag.toLowerCase().includes(q)
      );
    });
  }, [endpoints, activeTag, search]);

  const grouped = useMemo(() => {
    const map = new Map<string, FlattenedEndpoint[]>();
    for (const ep of filtered) {
      const bucket = map.get(ep.tag) ?? [];
      bucket.push(ep);
      map.set(ep.tag, bucket);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const schemas = spec?.components?.schemas ?? {};
  const baseUrl = spec?.servers?.[0]?.url ?? "https://api.wakebox.io";

  const toggleEndpoint = (anchor: string) => {
    setExpandedAnchors((prev) => {
      const next = new Set(prev);
      if (next.has(anchor)) next.delete(anchor);
      else next.add(anchor);
      return next;
    });
  };

  const allFilteredExpanded =
    filtered.length > 0 && filtered.every((ep) => expandedAnchors.has(ep.anchor));

  const toggleAllFiltered = () => {
    if (allFilteredExpanded) {
      setExpandedAnchors(new Set());
    } else {
      setExpandedAnchors(new Set(filtered.map((ep) => ep.anchor)));
    }
  };

  const handleCopyCurl = (ep: FlattenedEndpoint) => {
    const cmd = buildCurlExample(ep, baseUrl);
    void navigator.clipboard?.writeText(cmd).then(() => {
      setCopiedAnchor(ep.anchor);
      window.setTimeout(() => {
        setCopiedAnchor((curr) => (curr === ep.anchor ? null : curr));
      }, 1500);
    });
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface-raised text-on-surface">
      <header className="sticky top-0 z-30 border-b border-border bg-surface-raised/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center justify-between gap-4 px-5 md:px-6">
          <div className="flex items-center gap-3">
            <Link to="/" className="flex items-center gap-2.5 text-on-surface no-underline">
              <WakeboxLogo size={24} />
              <span className="text-[15px] font-semibold tracking-tight">Wakebox</span>
            </Link>
            <span className="text-border" aria-hidden="true">
              /
            </span>
            <span className="text-xs font-medium text-on-surface-secondary">API Specification</span>
          </div>

          <nav aria-label="API Specification" className="flex items-center gap-4 text-xs">
            <a
              href="https://api.wakebox.io/v1/openapi.json"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-[11px] text-on-surface-secondary no-underline hover:bg-surface-sunken hover:text-on-surface"
            >
              OpenAPI 3.1 JSON ↗
            </a>
            <Link to="/machines" className="text-on-surface-muted hover:text-on-surface">
              Dashboard
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1080px] flex-1 px-5 py-10 md:px-6 md:py-12">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-on-surface sm:text-3xl">
              {spec?.info.title ?? "Wakebox Control Plane API"}
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-on-surface-muted">
              {spec?.info.description ??
                "Complete OpenAPI 3.1 contract generated directly from @infrawrench/wakebox-contract."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-on-surface-muted">
            <span className="rounded border border-border bg-surface px-2 py-1">
              Base: {baseUrl}
            </span>
            {spec ? (
              <span className="rounded border border-border bg-surface px-2 py-1">
                OpenAPI {spec.openapi} · {endpoints.length} endpoints
              </span>
            ) : null}
          </div>
        </div>

        {/* Search & Tag Filter Bar */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter endpoints by path, method, or summary..."
              className="h-9 w-full max-w-sm rounded-md border border-border bg-surface px-3 text-xs text-on-surface placeholder:text-on-surface-muted focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={toggleAllFiltered}
              disabled={filtered.length === 0}
              className="h-9 cursor-pointer rounded-md border border-border bg-surface px-3 text-xs font-medium text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface disabled:opacity-50"
            >
              {allFilteredExpanded ? "Collapse all" : "Expand all"}
            </button>
          </div>

          <a
            href="/v1/openapi.json"
            download="wakebox-openapi.json"
            className="text-xs font-medium text-on-surface-secondary underline-offset-4 hover:text-on-surface hover:underline"
          >
            Download openapi.json
          </a>
        </div>

        {tags.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTag("all")}
              className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                activeTag === "all"
                  ? "border-on-surface bg-on-surface text-surface-raised"
                  : "border-border bg-surface text-on-surface-muted hover:text-on-surface"
              }`}
            >
              All ({endpoints.length})
            </button>
            {tags.map((tag) => {
              const count = endpoints.filter((e) => e.tag === tag).length;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setActiveTag(tag)}
                  className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    activeTag === tag
                      ? "border-on-surface bg-on-surface text-surface-raised"
                      : "border-border bg-surface text-on-surface-muted hover:text-on-surface"
                  }`}
                >
                  {tag} ({count})
                </button>
              );
            })}
          </div>
        ) : null}

        {error ? (
          <div className="mt-8 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-400">
            {error}
          </div>
        ) : !spec ? (
          <div className="mt-8 space-y-3" aria-busy="true">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-11 animate-pulse rounded-lg border border-border bg-surface"
              />
            ))}
          </div>
        ) : grouped.length === 0 ? (
          <div className="mt-8 rounded-lg border border-border bg-surface p-6 text-center text-xs text-on-surface-muted">
            No endpoints match &ldquo;{search}&rdquo;.
          </div>
        ) : (
          <div className="mt-8 space-y-8">
            {grouped.map(([tag, groupEndpoints]) => (
              <section key={tag}>
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="text-sm font-semibold tracking-tight text-on-surface">{tag}</h2>
                  <span className="font-mono text-[11px] text-on-surface-muted">
                    {groupEndpoints.length} {groupEndpoints.length === 1 ? "route" : "routes"}
                  </span>
                </div>

                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                  {groupEndpoints.map((ep) => {
                    const isExpanded = expandedAnchors.has(ep.anchor);
                    const reqSchema =
                      ep.operation.requestBody?.content?.["application/json"]?.schema;
                    const responseEntries = Object.entries(ep.operation.responses ?? {});
                    const params = ep.operation.parameters ?? [];

                    return (
                      <div key={ep.anchor} id={ep.anchor} className="scroll-mt-20">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => toggleEndpoint(ep.anchor)}
                          className="grid w-full cursor-pointer grid-cols-[4.25rem_minmax(0,1fr)_auto] items-center gap-3 bg-transparent px-4 py-3 text-left text-xs transition-colors hover:bg-surface-sunken/40 md:grid-cols-[4.5rem_21rem_minmax(0,1fr)_auto]"
                        >
                          <span
                            className={`font-mono font-semibold ${methodBadgeClass(ep.method)}`}
                          >
                            {ep.method}
                          </span>
                          <span className="truncate font-mono text-on-surface">{ep.path}</span>
                          <span className="col-span-2 text-on-surface-secondary md:col-span-1">
                            {ep.operation.summary ?? ep.operation.operationId ?? ""}
                          </span>
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 16 16"
                            fill="none"
                            aria-hidden="true"
                            className={`shrink-0 text-on-surface-muted transition-transform duration-150 ${
                              isExpanded ? "rotate-90 text-on-surface" : ""
                            }`}
                          >
                            <path
                              d="M6 3.5L10.5 8L6 12.5"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </button>

                        {isExpanded ? (
                          <div className="border-t border-border bg-surface-inset/50 px-4 py-4 md:px-5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-on-surface-muted">
                              <div className="flex flex-wrap items-center gap-2">
                                {ep.operation.operationId ? (
                                  <span className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-on-surface-secondary">
                                    {ep.operation.operationId}
                                  </span>
                                ) : null}
                                <span className="rounded border border-border bg-surface px-2 py-0.5 font-mono">
                                  Authorization: Bearer wbk_...
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleCopyCurl(ep)}
                                className="cursor-pointer rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-on-surface-secondary hover:text-on-surface"
                              >
                                {copiedAnchor === ep.anchor ? "Copied cURL" : "Copy cURL"}
                              </button>
                            </div>

                            {ep.operation.description ? (
                              <p className="mt-2.5 text-xs leading-relaxed text-on-surface-secondary">
                                {ep.operation.description}
                              </p>
                            ) : null}

                            {params.length > 0 ? (
                              <div className="mt-4">
                                <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-on-surface-muted uppercase">
                                  Parameters
                                </h3>
                                <div className="overflow-x-auto rounded-md border border-border bg-surface">
                                  <table className="w-full border-collapse text-left text-[11.5px]">
                                    <tbody className="divide-y divide-border">
                                      {params.map((p) => (
                                        <tr key={`${p.in}-${p.name}`}>
                                          <td className="w-40 px-3 py-1.5 font-mono text-on-surface">
                                            {p.name}
                                            {p.required ? (
                                              <span className="ml-1 text-rose-500">*</span>
                                            ) : null}
                                          </td>
                                          <td className="w-20 px-3 py-1.5 font-mono text-on-surface-muted">
                                            {p.in}
                                          </td>
                                          <td className="px-3 py-1.5 font-mono text-on-surface-secondary">
                                            {summarizeType(p.schema, schemas)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            ) : null}

                            <div className="mt-4 grid gap-3 lg:grid-cols-2">
                              {reqSchema ? (
                                <div className="overflow-hidden rounded-lg border border-border bg-surface">
                                  <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-on-surface-muted">
                                    <span className="font-medium text-on-surface-secondary">
                                      Request body schema
                                    </span>
                                    <span className="font-mono">application/json</span>
                                  </div>
                                  <pre className="code-surface m-0 max-h-80 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-on-surface">
                                    <code>
                                      {JSON.stringify(resolveSchema(reqSchema, schemas), null, 2)}
                                    </code>
                                  </pre>
                                </div>
                              ) : null}

                              {responseEntries.map(([status, resp]) => {
                                const resSchema = resp.content?.["application/json"]?.schema;
                                const isSuccess = status.startsWith("2");
                                if (!isSuccess && !resSchema) return null;
                                return (
                                  <div
                                    key={status}
                                    className="overflow-hidden rounded-lg border border-border bg-surface"
                                  >
                                    <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-on-surface-muted">
                                      <span className="font-medium text-on-surface-secondary">
                                        Response {status}
                                        {resp.description ? ` · ${resp.description}` : ""}
                                      </span>
                                      <span
                                        className={`font-mono ${
                                          isSuccess
                                            ? "text-emerald-600 dark:text-emerald-400"
                                            : "text-on-surface-muted"
                                        }`}
                                      >
                                        {status}
                                      </span>
                                    </div>
                                    <pre className="code-surface m-0 max-h-80 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-on-surface">
                                      <code>
                                        {resSchema
                                          ? JSON.stringify(
                                              resolveSchema(resSchema, schemas),
                                              null,
                                              2,
                                            )
                                          : (resp.description ?? "Empty body")}
                                      </code>
                                    </pre>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

export const Route = createFileRoute("/docs")({
  component: ApiSpecPage,
});
