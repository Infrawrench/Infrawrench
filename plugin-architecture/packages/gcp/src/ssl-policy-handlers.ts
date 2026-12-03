import type { CreateResourceConfig, ResourceInstance } from "@infrawrench/plugin-base";
import type { GcpCreateContext } from "./create-context.js";
import { hostedFetch } from "./host-fetch.js";
import { GCP_REGIONS } from "./regions.js";
import { sslPolicyInstance } from "./resource-listers/tls.js";
import {
  SSL_POLICY_MIN_TLS_VERSIONS,
  SSL_POLICY_PQ_KEY_EXCHANGE,
  SSL_POLICY_PROFILES,
} from "./resources/ssl-policy.js";
import type { GcpClientContext } from "./shared.js";

const COMPUTE = "https://compute.googleapis.com/compute/v1";

/** Predefined profiles only: a CUSTOM profile needs its cipher list, which the form has no picker for. */
const PROFILE_OPTIONS = [
  { id: "COMPATIBLE", label: "Compatible (widest client support)" },
  { id: "MODERN", label: "Modern" },
  { id: "RESTRICTED", label: "Restricted (strictest)" },
  { id: "FIPS_202205", label: "FIPS 202205" },
];

const TLS_VERSION_OPTIONS = [
  { id: "TLS_1_0", label: "TLS 1.0" },
  { id: "TLS_1_1", label: "TLS 1.1" },
  { id: "TLS_1_2", label: "TLS 1.2" },
  { id: "TLS_1_3", label: "TLS 1.3 (needs the Restricted profile)" },
];

const PQ_OPTIONS = [
  { id: "DEFAULT", label: "Default (hybrid key exchange on)" },
  { id: "ENABLED", label: "Enabled" },
  { id: "DEFERRED", label: "Deferred (off until October 2027)" },
];

const GLOBAL_SCOPE = "global";

function oneOf(allowed: readonly string[], value: string | undefined, what: string): string {
  const v = (value ?? "").trim();
  if (!allowed.includes(v)) throw new Error(`${what} must be one of ${allowed.join(", ")}`);
  return v;
}

export const sslPolicyCreateConfigHandlers: Record<
  string,
  (ctx: GcpCreateContext, parentResourceId?: string) => Promise<CreateResourceConfig>
> = {
  "ssl-policy": async () => ({
    fields: [
      {
        key: "name",
        label: "Policy Name",
        kind: "text",
        required: true,
        description: "Lowercase letters, numbers and hyphens, starting with a letter",
      },
      {
        key: "scope",
        label: "Scope",
        kind: "select",
        required: true,
        description:
          "Global policies attach to global and classic load balancers, regional ones to regional load balancers in that region",
        options: [
          { id: GLOBAL_SCOPE, label: "Global" },
          ...GCP_REGIONS.map((r) => ({
            id: r.id,
            label: r.location ? `${r.id} (${r.location})` : r.id,
          })),
        ],
        defaultValue: GLOBAL_SCOPE,
      },
      {
        key: "profile",
        label: "Profile",
        kind: "select",
        required: true,
        options: PROFILE_OPTIONS,
        defaultValue: "MODERN",
      },
      {
        key: "minTlsVersion",
        label: "Minimum TLS Version",
        kind: "select",
        required: true,
        options: TLS_VERSION_OPTIONS,
        defaultValue: "TLS_1_2",
      },
      {
        key: "postQuantumKeyExchange",
        label: "Post-Quantum Key Exchange",
        kind: "select",
        required: false,
        description:
          "Whether the load balancer negotiates the hybrid X25519MLKEM768 key exchange with clients that support it",
        options: PQ_OPTIONS,
        defaultValue: "DEFAULT",
      },
      { key: "description", label: "Description", kind: "text", required: false },
    ],
  }),
};

export const sslPolicyCreateResourceHandlers: Record<
  string,
  (
    ctx: GcpCreateContext,
    accountId: string,
    fields: Record<string, string>,
    parentResourceId?: string,
  ) => Promise<ResourceInstance>
> = {
  "ssl-policy": async (ctx, accountId, fields) => {
    const name = (fields["name"] ?? "").trim();
    if (!name) throw new Error("An SSL policy needs a name");
    const scope = (fields["scope"] ?? "").trim() || GLOBAL_SCOPE;
    if (scope !== GLOBAL_SCOPE && !GCP_REGIONS.some((r) => r.id === scope)) {
      throw new Error(`Unknown region "${scope}"`);
    }
    const body: Record<string, unknown> = {
      name,
      profile: oneOf(
        PROFILE_OPTIONS.map((o) => o.id),
        fields["profile"] || "MODERN",
        "Profile",
      ),
      minTlsVersion: oneOf(
        SSL_POLICY_MIN_TLS_VERSIONS,
        fields["minTlsVersion"] || "TLS_1_2",
        "Minimum TLS version",
      ),
      postQuantumKeyExchange: oneOf(
        SSL_POLICY_PQ_KEY_EXCHANGE,
        fields["postQuantumKeyExchange"] || "DEFAULT",
        "Post-quantum key exchange",
      ),
    };
    const description = (fields["description"] ?? "").trim();
    if (description) body["description"] = description;

    const collection =
      scope === GLOBAL_SCOPE ? "global/sslPolicies" : `regions/${scope}/sslPolicies`;
    const tok = await ctx.token();
    const res = await hostedFetch(ctx, `${COMPUTE}/projects/${ctx.project}/${collection}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`SSL policy create failed: ${res.status}: ${await res.text()}`);
    return sslPolicyInstance(ctx, accountId, {
      ...body,
      ...(scope === GLOBAL_SCOPE ? {} : { region: scope }),
    });
  },
};

/**
 * Edit a policy's profile, minimum TLS version, post-quantum key exchange or
 * description. Compute refuses a patch without the policy's current
 * fingerprint (412), so the policy is read first.
 */
export async function updateSslPolicy(
  ctx: GcpClientContext,
  resource: ResourceInstance,
  fields: Record<string, string>,
): Promise<void> {
  const path = resource.externalId ?? "";
  if (!/^(global|regions\/[^/]+)\/sslPolicies\/[^/]+$/.test(path)) {
    throw new Error("Cannot determine the SSL policy to update");
  }
  const body: Record<string, unknown> = {};
  const enums = [
    ["profile", SSL_POLICY_PROFILES, "Profile"],
    ["minTlsVersion", SSL_POLICY_MIN_TLS_VERSIONS, "Minimum TLS version"],
    ["postQuantumKeyExchange", SSL_POLICY_PQ_KEY_EXCHANGE, "Post-quantum key exchange"],
  ] as const;
  for (const [key, allowed, label] of enums) {
    const next = fields[key]?.trim();
    if (next && next !== String(resource.fields[key] ?? ""))
      body[key] = oneOf(allowed, next, label);
  }
  if (body["profile"] === "CUSTOM") {
    throw new Error(
      "A CUSTOM profile needs its list of cipher suites, which is set in the Google Cloud console",
    );
  }
  const description = fields["description"];
  if (description !== undefined && description !== String(resource.fields["description"] ?? "")) {
    body["description"] = description;
  }
  if (Object.keys(body).length === 0) return;
  // Leaving CUSTOM for a predefined profile: the API wants the cipher list emptied too.
  if (body["profile"] !== undefined && String(resource.fields["profile"] ?? "") === "CUSTOM") {
    body["customFeatures"] = [];
  }

  const url = `${COMPUTE}/projects/${ctx.project}/${path}`;
  const current = await ctx.get<{ fingerprint?: string }>(url);
  const tok = await ctx.token();
  const res = await hostedFetch(ctx, url, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, fingerprint: current.fingerprint }),
  });
  if (!res.ok) throw new Error(`GCP Compute API ${res.status}: ${await res.text()}`);
}
