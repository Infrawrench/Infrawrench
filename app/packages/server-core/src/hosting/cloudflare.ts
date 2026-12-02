/**
 * Cloudflare, as the engine uses it: user Workers in our Workers for
 * Platforms dispatch namespace, and Cloudflare for SaaS custom hostnames on
 * the user-app zone. Pure request builders and answer parsers are exported
 * on their own so tests check the wire shapes without a network.
 *
 * Verified against Cloudflare's documentation on 2026-12-02:
 * - Upload a user Worker:
 *   https://developers.cloudflare.com/api/resources/workers_for_platforms/subresources/dispatch/subresources/namespaces/subresources/scripts/methods/update/
 *   (`PUT /accounts/{account_id}/workers/dispatch/namespaces/{namespace}/scripts/{script}`,
 *   `multipart/form-data` with a `metadata` part).
 * - Metadata fields, binding shapes and module content types:
 *   https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/
 * - Tags (at most 8, no `,` or `&`), listing and deleting by tag:
 *   https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/tags/
 * - Placement hints (`{ mode: "smart" }`, `{ region }`):
 *   https://developers.cloudflare.com/workers/configuration/placement/
 * - Custom hostnames and their validation status:
 *   https://developers.cloudflare.com/api/resources/custom_hostnames/
 *   https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/domain-support/hostname-validation/validation-status/
 *   https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/security/certificate-management/issue-and-validate/validate-certificates/txt/
 */
import { hostingWorkerScriptTags, parseHostingWorkerScriptTags } from "@infrawrench/client-core";
import { cloudflareWorkersConfig, cloudflareZoneConfig } from "./config.js";
import { HostingUpstreamError, upstream, upstreamJson, type Fetcher } from "./http.js";

const API = "https://api.cloudflare.com/client/v4";
const UPSTREAM = "Cloudflare";

// ---------------------------------------------------------------------------
// User Workers
// ---------------------------------------------------------------------------

/** A module of a Worker upload, by the content type Cloudflare reads it as. */
export interface WorkerModule {
  name: string;
  type: "esm" | "cjs" | "text" | "data" | "wasm" | "sourcemap";
  content: Uint8Array | string;
}

const MODULE_CONTENT_TYPES: Record<WorkerModule["type"], string> = {
  esm: "application/javascript+module",
  cjs: "application/javascript",
  text: "text/plain",
  data: "application/octet-stream",
  wasm: "application/wasm",
  sourcemap: "application/source-map",
};

/** A binding as the upload metadata names it (`type` plus that type's fields). */
export type WorkerBinding =
  | { type: "plain_text"; name: string; text: string }
  | { type: "secret_text"; name: string; text: string }
  | { type: "kv_namespace"; name: string; namespace_id: string }
  | { type: "d1"; name: string; id: string }
  | { type: "r2_bucket"; name: string; bucket_name: string; jurisdiction?: string }
  | {
      type: "durable_object_namespace";
      name: string;
      class_name: string;
      script_name?: string;
    }
  | { type: "hyperdrive"; name: string; id: string };

export interface WorkerUpload {
  mainModule: string;
  modules: readonly WorkerModule[];
  compatibilityDate: string;
  compatibilityFlags: readonly string[];
  bindings: readonly WorkerBinding[];
  /** At most 8, none containing `,` or `&`. */
  tags: readonly string[];
  /** Worker names that receive this Worker's logs and exceptions. */
  tailConsumers: readonly string[];
  placement: { mode: "smart" } | { region: string } | null;
}

/** The most tags Cloudflare keeps on one script. */
export const MAX_WORKER_TAGS = 8;

/** Why an upload would be refused before it is sent, or null. */
export function workerUploadProblem(upload: WorkerUpload): string | null {
  if (!upload.modules.some((m) => m.name === upload.mainModule)) {
    return `The main module ${upload.mainModule} is not among the uploaded modules`;
  }
  if (upload.tags.length > MAX_WORKER_TAGS)
    return `A Worker carries at most ${MAX_WORKER_TAGS} tags`;
  const bad = upload.tags.find((t) => t.length === 0 || /[,&]/.test(t));
  if (bad !== undefined) return `The tag "${bad}" is empty or holds a comma or an ampersand`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(upload.compatibilityDate)) {
    return `The compatibility date ${upload.compatibilityDate} is not YYYY-MM-DD`;
  }
  const names = new Set<string>();
  for (const m of upload.modules) {
    if (names.has(m.name)) return `Two modules are named ${m.name}`;
    names.add(m.name);
  }
  return null;
}

/** The `metadata` part of an upload, as JSON. */
export function workerUploadMetadata(upload: WorkerUpload): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    main_module: upload.mainModule,
    compatibility_date: upload.compatibilityDate,
    bindings: upload.bindings,
    tags: [...upload.tags],
  };
  if (upload.compatibilityFlags.length > 0) {
    metadata["compatibility_flags"] = [...upload.compatibilityFlags];
  }
  if (upload.tailConsumers.length > 0) {
    metadata["tail_consumers"] = upload.tailConsumers.map((service) => ({ service }));
  }
  if (upload.placement) metadata["placement"] = upload.placement;
  return metadata;
}

/** The multipart body: `metadata` first, then one part per module, named by its file name. */
export function workerUploadForm(upload: WorkerUpload): FormData {
  const problem = workerUploadProblem(upload);
  if (problem) throw new Error(problem);
  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(workerUploadMetadata(upload))], { type: "application/json" }),
  );
  for (const module of upload.modules) {
    const bytes =
      typeof module.content === "string"
        ? module.content
        : // A copy into a plain ArrayBuffer, which Blob takes on every runtime.
          new Uint8Array(module.content).buffer;
    form.append(
      module.name,
      new Blob([bytes], { type: MODULE_CONTENT_TYPES[module.type] }),
      module.name,
    );
  }
  return form;
}

const scriptsUrl = (accountId: string, namespace: string): string =>
  `${API}/accounts/${encodeURIComponent(accountId)}/workers/dispatch/namespaces/${encodeURIComponent(namespace)}/scripts`;

/** Upload (or replace) a user Worker in the dispatch namespace. */
export async function uploadUserWorker(
  script: string,
  upload: WorkerUpload,
  fetcher?: Fetcher,
): Promise<void> {
  const cf = cloudflareWorkersConfig();
  await upstream({
    upstream: UPSTREAM,
    url: `${scriptsUrl(cf.accountId, cf.namespace)}/${encodeURIComponent(script)}`,
    token: cf.token,
    method: "PUT",
    body: workerUploadForm(upload),
    timeoutMs: 120_000,
    ...(fetcher ? { fetcher } : {}),
  });
}

/** Delete one user Worker; one that is already gone is not an error. */
export async function deleteUserWorker(script: string, fetcher?: Fetcher): Promise<void> {
  const cf = cloudflareWorkersConfig();
  try {
    await upstream({
      upstream: UPSTREAM,
      url: `${scriptsUrl(cf.accountId, cf.namespace)}/${encodeURIComponent(script)}`,
      token: cf.token,
      method: "DELETE",
      ...(fetcher ? { fetcher } : {}),
    });
  } catch (err) {
    if (err instanceof HostingUpstreamError && err.status === 404) return;
    throw err;
  }
}

/** The scripts of the namespace carrying `tag`, with their tags. */
export async function listUserWorkersByTag(
  tag: string,
  fetcher?: Fetcher,
): Promise<{ id: string; tags: string[] }[]> {
  const cf = cloudflareWorkersConfig();
  const body = await upstreamJson<{ result?: { id?: unknown; tags?: unknown }[] | null }>({
    upstream: UPSTREAM,
    url: `${scriptsUrl(cf.accountId, cf.namespace)}?tags=${encodeURIComponent(`${tag}:yes`)}`,
    token: cf.token,
    ...(fetcher ? { fetcher } : {}),
  });
  return (body?.result ?? []).flatMap((s) =>
    typeof s.id === "string"
      ? [
          {
            id: s.id,
            tags: Array.isArray(s.tags)
              ? s.tags.filter((t): t is string => typeof t === "string")
              : [],
          },
        ]
      : [],
  );
}

// ---------------------------------------------------------------------------
// Tags we put on every user Worker
// ---------------------------------------------------------------------------

/** On every user Worker we upload, so the reaper can find ours. */
export const WORKER_HOSTING_TAG = "infrawrench-hosting";

/**
 * The tags of a release's Worker: ours, then client-core's
 * `hostingWorkerScriptTags` (organization, project, environment, release and
 * service), which the router's tail Worker reads back to file the Worker's
 * logs. Six of the eight Cloudflare keeps.
 */
export function workerTags(input: {
  organizationId: string;
  projectId: string;
  environmentId: string;
  releaseId: string;
  serviceName: string;
}): string[] {
  return [WORKER_HOSTING_TAG, ...hostingWorkerScriptTags(input)];
}

/** The id behind one of `workerTags`' tags, or null. */
export function workerTagValue(
  tags: readonly string[],
  field: "organizationId" | "projectId" | "environmentId" | "releaseId",
): string | null {
  return parseHostingWorkerScriptTags(tags)[field];
}

// ---------------------------------------------------------------------------
// Custom hostnames (Cloudflare for SaaS)
// ---------------------------------------------------------------------------

/** What the engine keeps of a custom hostname. */
export interface CustomHostnameState {
  id: string;
  hostname: string;
  /** `active` once the hostname is verified and its certificate issued. */
  status: "pending" | "active" | "failed";
  /** DNS records the team adds, in the order they should. */
  records: { type: string; name: string; value: string }[];
  /** Why it is not active yet, in Cloudflare's words; null when nothing is wrong. */
  message: string | null;
}

/** SSL statuses that end without a certificate: the hostname has to be validated again. */
const SSL_FAILED = new Set([
  "validation_timed_out",
  "issuance_timed_out",
  "deployment_timed_out",
  "deletion_timed_out",
  "expired",
]);

/** Hostname statuses that mean it no longer serves through us. */
const HOSTNAME_FAILED = new Set(["moved", "deleted", "blocked"]);

/**
 * A custom hostname answer (`result` of create or get) as the engine reads
 * it: ready only when both the hostname and its certificate are `active`.
 * Records are the ownership TXT (or the CNAME that proves it by itself),
 * then each certificate validation TXT not yet seen.
 */
export function parseCustomHostname(
  result: unknown,
  cnameTarget: string,
): CustomHostnameState | null {
  if (typeof result !== "object" || result === null) return null;
  const r = result as Record<string, unknown>;
  if (typeof r["id"] !== "string" || typeof r["hostname"] !== "string") return null;
  const hostname = r["hostname"];
  const hostStatus = typeof r["status"] === "string" ? r["status"] : "pending";
  const ssl = (typeof r["ssl"] === "object" && r["ssl"] !== null ? r["ssl"] : {}) as Record<
    string,
    unknown
  >;
  const sslStatus = typeof ssl["status"] === "string" ? ssl["status"] : "pending_validation";

  const records: CustomHostnameState["records"] = [
    { type: "CNAME", name: hostname, value: cnameTarget },
  ];
  const ownership = r["ownership_verification"] as Record<string, unknown> | undefined;
  if (
    hostStatus !== "active" &&
    ownership &&
    typeof ownership["name"] === "string" &&
    typeof ownership["value"] === "string"
  ) {
    records.push({
      type: typeof ownership["type"] === "string" ? ownership["type"].toUpperCase() : "TXT",
      name: ownership["name"],
      value: ownership["value"],
    });
  }
  const validation = Array.isArray(ssl["validation_records"]) ? ssl["validation_records"] : [];
  for (const v of validation as Record<string, unknown>[]) {
    if (typeof v["txt_name"] === "string" && typeof v["txt_value"] === "string") {
      if (!records.some((rec) => rec.name === v["txt_name"] && rec.value === v["txt_value"])) {
        records.push({ type: "TXT", name: v["txt_name"], value: v["txt_value"] });
      }
    }
  }

  const errors: string[] = [];
  for (const list of [r["verification_errors"], ssl["validation_errors"]]) {
    if (!Array.isArray(list)) continue;
    for (const e of list as unknown[]) {
      if (typeof e === "string") errors.push(e);
      else if (
        typeof e === "object" &&
        e !== null &&
        typeof (e as { message?: unknown }).message === "string"
      ) {
        errors.push((e as { message: string }).message);
      }
    }
  }

  let status: CustomHostnameState["status"] = "pending";
  if (hostStatus === "active" && sslStatus === "active") status = "active";
  else if (HOSTNAME_FAILED.has(hostStatus) || SSL_FAILED.has(sslStatus)) status = "failed";

  let message: string | null = errors.length > 0 ? errors.join("; ") : null;
  if (status === "failed" && message === null) {
    message = SSL_FAILED.has(sslStatus)
      ? `The certificate was not issued (${sslStatus.replace(/_/g, " ")}); check the records and verify again.`
      : `The hostname is ${hostStatus} at Cloudflare.`;
  }
  if (status === "pending" && message === null) {
    message =
      hostStatus !== "active"
        ? "Waiting for the DNS records."
        : `Waiting for the certificate (${sslStatus.replace(/_/g, " ")}).`;
  }
  return { id: r["id"], hostname, status, records, message: status === "active" ? null : message };
}

/** The create body: TXT validation, so the certificate can be issued before traffic moves. */
export function customHostnameCreateBody(hostname: string): Record<string, unknown> {
  return {
    hostname,
    ssl: { method: "txt", type: "dv", settings: { min_tls_version: "1.2" } },
  };
}

const hostnamesUrl = (zoneId: string): string =>
  `${API}/zones/${encodeURIComponent(zoneId)}/custom_hostnames`;

export async function createCustomHostname(
  hostname: string,
  cnameTarget: string,
  fetcher?: Fetcher,
): Promise<CustomHostnameState> {
  const cf = cloudflareZoneConfig();
  const body = await upstreamJson<{ result?: unknown }>({
    upstream: UPSTREAM,
    url: hostnamesUrl(cf.zoneId),
    token: cf.token,
    method: "POST",
    body: JSON.stringify(customHostnameCreateBody(hostname)),
    contentType: "application/json",
    ...(fetcher ? { fetcher } : {}),
  });
  const state = parseCustomHostname(body?.result, cnameTarget);
  if (!state)
    throw new HostingUpstreamError(UPSTREAM, 200, "Cloudflare answered without a hostname");
  return state;
}

/** The hostname's state now; null when Cloudflare no longer has it. */
export async function getCustomHostname(
  id: string,
  cnameTarget: string,
  fetcher?: Fetcher,
): Promise<CustomHostnameState | null> {
  const cf = cloudflareZoneConfig();
  try {
    const body = await upstreamJson<{ result?: unknown }>({
      upstream: UPSTREAM,
      url: `${hostnamesUrl(cf.zoneId)}/${encodeURIComponent(id)}`,
      token: cf.token,
      ...(fetcher ? { fetcher } : {}),
    });
    return parseCustomHostname(body?.result, cnameTarget);
  } catch (err) {
    if (err instanceof HostingUpstreamError && err.status === 404) return null;
    throw err;
  }
}

/** Ask Cloudflare to check the certificate's validation records again. */
export async function revalidateCustomHostname(
  id: string,
  cnameTarget: string,
  fetcher?: Fetcher,
): Promise<CustomHostnameState | null> {
  const cf = cloudflareZoneConfig();
  const body = await upstreamJson<{ result?: unknown }>({
    upstream: UPSTREAM,
    url: `${hostnamesUrl(cf.zoneId)}/${encodeURIComponent(id)}`,
    token: cf.token,
    method: "PATCH",
    body: JSON.stringify({ ssl: { method: "txt", type: "dv" } }),
    contentType: "application/json",
    ...(fetcher ? { fetcher } : {}),
  });
  return parseCustomHostname(body?.result, cnameTarget);
}

/** Delete a custom hostname; one already gone is not an error. */
export async function deleteCustomHostname(id: string, fetcher?: Fetcher): Promise<void> {
  const cf = cloudflareZoneConfig();
  try {
    await upstream({
      upstream: UPSTREAM,
      url: `${hostnamesUrl(cf.zoneId)}/${encodeURIComponent(id)}`,
      token: cf.token,
      method: "DELETE",
      ...(fetcher ? { fetcher } : {}),
    });
  } catch (err) {
    if (err instanceof HostingUpstreamError && err.status === 404) return;
    throw err;
  }
}
