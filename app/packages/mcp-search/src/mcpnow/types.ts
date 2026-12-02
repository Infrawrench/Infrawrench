// The parts of MCPNow's wire format this engine reads
// (https://mcpnow.app, "Event types" and "Feeds & history"). Everything in a
// probe result is what a server says about itself: untrusted, possibly
// hostile, and possibly a newer shape than this file knows. So decoding is
// lenient and bounded: unknown values become null, strings are clipped, and
// lists are capped, rather than failing a whole event.

export type ServerStatus = "ok" | "auth_required" | "unreachable" | "removed" | "unknown";

export interface ProbeTool {
  name: string;
  title: string | null;
  description: string | null;
  inputSchema: unknown;
  readOnly: boolean | null;
  destructive: boolean | null;
}

export interface ProbePrompt {
  name: string;
  description: string | null;
}

export interface ProbeResource {
  uri: string;
  name: string | null;
  description: string | null;
  mimeType: string | null;
  template: boolean;
}

export interface Provider {
  name: string | null;
  title: string | null;
  description: string | null;
  version: string | null;
  iconUrl: string | null;
  websiteUrl: string | null;
  documentationUrl: string | null;
  privacyPolicyUrl: string | null;
  termsOfServiceUrl: string | null;
  supportUrl: string | null;
}

/** `mcp.server.updated` data, or the `info` of `/server?url=`. */
export interface ProbeResult {
  url: string;
  status: "ok" | "auth_required";
  era: string | null;
  transport: string | null;
  protocolVersion: string | null;
  instructions: string | null;
  serverName: string | null;
  serverTitle: string | null;
  serverVersion: string | null;
  /** null: the server did not declare tools or they could not be read. */
  tools: ProbeTool[] | null;
  prompts: ProbePrompt[] | null;
  resources: ProbeResource[] | null;
  truncated: boolean;
  authRequired: boolean;
  provider: Provider;
  card: { sameOrigin: boolean; urls: string[]; description: string | null } | null;
  probedAt: number | null;
}

export type McpNowEvent =
  | { kind: "updated"; id: string; seq: number | null; time: number; data: ProbeResult }
  | { kind: "unreachable"; id: string; seq: number | null; time: number; url: string }
  | { kind: "removed"; id: string; seq: number | null; time: number; url: string }
  | { kind: "ping"; id: string }
  | { kind: "other"; id: string; seq: number | null; type: string };

export interface ServerListEntry {
  url: string;
  firstSeenAt: number;
  lastStatus: string | null;
}

/** Hard caps on what one server may put in our database and index. */
export const LIMITS = {
  tools: 1000,
  prompts: 500,
  resources: 500,
  text: 4000,
  shortText: 300,
  urls: 50,
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function str(value: unknown, max: number = LIMITS.shortText): string | null {
  if (typeof value !== "string") return null;
  // Control characters other than newline and tab never render usefully and
  // can hide text from a reader; drop them.
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function time(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** An `https:` URL with a hostname, or null. Nothing else is ever linked. */
export function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function list<T>(value: unknown, max: number, item: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const v of value) {
    if (out.length >= max) break;
    const decoded = item(v);
    if (decoded !== null) out.push(decoded);
  }
  return out;
}

function tool(value: unknown): ProbeTool | null {
  if (!isRecord(value)) return null;
  const name = str(value.name, 128);
  if (!name) return null;
  const annotations = isRecord(value.annotations) ? value.annotations : {};
  return {
    name,
    title: str(value.title) ?? str(annotations.title),
    description: str(value.description, LIMITS.text),
    inputSchema: isRecord(value.inputSchema) ? value.inputSchema : null,
    readOnly: bool(annotations.readOnlyHint),
    destructive: bool(annotations.destructiveHint),
  };
}

function prompt(value: unknown): ProbePrompt | null {
  if (!isRecord(value)) return null;
  const name = str(value.name, 128);
  return name ? { name, description: str(value.description, LIMITS.text) } : null;
}

function resource(template: boolean) {
  return (value: unknown): ProbeResource | null => {
    if (!isRecord(value)) return null;
    const uri = str(template ? value.uriTemplate : value.uri, 512);
    if (!uri) return null;
    return {
      uri,
      name: str(value.name) ?? str(value.title),
      description: str(value.description, LIMITS.text),
      mimeType: str(value.mimeType, 100),
      template,
    };
  };
}

function iconUrl(icons: unknown): string | null {
  if (!Array.isArray(icons)) return null;
  for (const icon of icons) {
    const src = isRecord(icon) ? httpsUrl(icon.src) : null;
    if (src) return src;
  }
  return null;
}

function provider(value: unknown, serverInfo: Record<string, unknown>): Provider {
  const p = isRecord(value) ? value : {};
  return {
    name: str(p.name) ?? str(serverInfo.name),
    title: str(p.title) ?? str(serverInfo.title),
    description: str(p.description, LIMITS.text),
    version: str(p.version, 64) ?? str(serverInfo.version, 64),
    iconUrl: iconUrl(p.icons) ?? iconUrl(serverInfo.icons),
    websiteUrl: httpsUrl(p.website_url) ?? httpsUrl(serverInfo.websiteUrl),
    documentationUrl: httpsUrl(p.documentation_url),
    privacyPolicyUrl: httpsUrl(p.privacy_policy_url),
    termsOfServiceUrl: httpsUrl(p.terms_of_service_url),
    supportUrl: httpsUrl(p.support_url),
  };
}

/** Every https URL a server card names (its remotes, website, repository). */
function cardUrls(card: Record<string, unknown>): string[] {
  const urls: string[] = [];
  const push = (v: unknown) => {
    const u = httpsUrl(v);
    if (u && urls.length < LIMITS.urls) urls.push(u);
  };
  push(card.websiteUrl);
  if (isRecord(card.repository)) push(card.repository.url);
  if (Array.isArray(card.remotes)) for (const r of card.remotes) if (isRecord(r)) push(r.url);
  return urls;
}

/** A probe result, or null when it has no usable URL or status. */
export function decodeProbe(value: unknown): ProbeResult | null {
  if (!isRecord(value)) return null;
  const url = httpsUrl(value.url);
  const status = value.status;
  if (!url || (status !== "ok" && status !== "auth_required")) return null;
  const serverInfo = isRecord(value.server_info) ? value.server_info : {};
  const auth = isRecord(value.auth) ? value.auth : {};
  const cardEnvelope = isRecord(value.server_card) ? value.server_card : null;
  const card = cardEnvelope && isRecord(cardEnvelope.card) ? cardEnvelope.card : null;
  return {
    url,
    status,
    era: str(value.era, 40),
    transport: str(value.transport, 40),
    protocolVersion: str(value.protocol_version, 20),
    instructions: str(value.instructions, LIMITS.text),
    serverName: str(serverInfo.name),
    serverTitle: str(serverInfo.title),
    serverVersion: str(serverInfo.version, 64),
    tools: list(value.tools, LIMITS.tools, tool),
    prompts: list(value.prompts, LIMITS.prompts, prompt),
    resources: mergeResources(value.resources, value.resource_templates),
    truncated: value.truncated === true,
    authRequired: auth.required === true || status === "auth_required",
    provider: provider(value.provider, serverInfo),
    card:
      card && cardEnvelope
        ? {
            sameOrigin: cardEnvelope.same_origin === true,
            urls: cardUrls(card),
            description: str(card.description, LIMITS.text),
          }
        : null,
    probedAt: time(value.probed_at),
  };
}

function mergeResources(resources: unknown, templates: unknown): ProbeResource[] | null {
  const a = list(resources, LIMITS.resources, resource(false));
  const b = list(templates, LIMITS.resources, resource(true));
  if (a === null && b === null) return null;
  return [...(a ?? []), ...(b ?? [])].slice(0, LIMITS.resources);
}

/** One event envelope, or null when it is not one. */
export function decodeEvent(value: unknown): McpNowEvent | null {
  if (!isRecord(value) || value.version !== "1") return null;
  const id = str(value.id, 200);
  const type = str(value.type, 100);
  if (!id || !type) return null;
  if (type === "mcpnow.ping") return { kind: "ping", id };
  const seq = typeof value.seq === "number" && Number.isSafeInteger(value.seq) ? value.seq : null;
  const at = time(value.time) ?? Date.now();
  const data = isRecord(value.data) ? value.data : {};
  if (type === "mcp.server.updated") {
    const probe = decodeProbe(data);
    return probe
      ? { kind: "updated", id, seq, time: at, data: probe }
      : { kind: "other", id, seq, type };
  }
  if (type === "mcp.server.unreachable" || type === "mcp.server.removed") {
    const url = httpsUrl(data.url);
    if (!url) return { kind: "other", id, seq, type };
    return type === "mcp.server.unreachable"
      ? { kind: "unreachable", id, seq, time: at, url }
      : { kind: "removed", id, seq, time: at, url };
  }
  return { kind: "other", id, seq, type };
}

export function decodeServerListEntry(value: unknown): ServerListEntry | null {
  if (!isRecord(value)) return null;
  const url = httpsUrl(value.url);
  if (!url) return null;
  return {
    url,
    firstSeenAt: time(value.first_seen_at) ?? Date.now(),
    lastStatus: str(value.last_status, 40),
  };
}

export { isRecord, str };
