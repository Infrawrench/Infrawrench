/**
 * Editing a Front Door custom domain's TLS key exchange policy.
 *
 * `tlsSettings` is replaced as a whole by a PATCH and `certificateType` is
 * required in it, so the domain is read first and its settings are sent back
 * with only the key exchange policy changed.
 * https://learn.microsoft.com/azure/frontdoor/tls-key-exchange-policy
 */
import type { ResourceInstance } from "@infrawrench/plugin-base";
import {
  FRONT_DOOR_API_VERSION,
  FRONT_DOOR_GROUP_POLICIES,
  FRONT_DOOR_TLS_GROUPS,
} from "./front-door-tls.js";
import { ARM, type AzureHttpContext } from "./shared.js";

/** `rg/profile/name` as the ARM path of a profile's child. */
export function frontDoorChildPath(
  subscriptionId: string,
  collection: "afdEndpoints" | "customDomains",
  externalId: string,
): string {
  const [rg, profile, name] = externalId.split("/");
  if (!rg || !profile || !name) {
    throw new Error("Cannot determine the Front Door profile and name for this resource");
  }
  return `/subscriptions/${subscriptionId}/resourceGroups/${encodeURIComponent(rg)}/providers/Microsoft.Cdn/profiles/${encodeURIComponent(profile)}/${collection}/${encodeURIComponent(name)}`;
}

/** The groups a person typed, checked against Azure's names (case-insensitively). */
export function parseFrontDoorGroups(value: string): string[] {
  const byLower = new Map(FRONT_DOOR_TLS_GROUPS.map((g) => [g.toLowerCase(), g] as const));
  const groups: string[] = [];
  for (const part of value.split(",")) {
    const typed = part.trim();
    if (!typed) continue;
    const group = byLower.get(typed.toLowerCase());
    if (!group) {
      throw new Error(
        `"${typed}" is not a Front Door key exchange group. Choose from ${FRONT_DOOR_TLS_GROUPS.join(", ")}.`,
      );
    }
    if (!groups.includes(group)) groups.push(group);
  }
  return groups;
}

export async function updateFrontDoorDomain(
  ctx: AzureHttpContext,
  resource: ResourceInstance,
  fields: Record<string, string>,
): Promise<void> {
  const policy = fields["serverTlsGroupPolicy"];
  if (!policy) throw new Error("Choose a key exchange policy");
  if (!(FRONT_DOOR_GROUP_POLICIES as readonly string[]).includes(policy)) {
    throw new Error(`"${policy}" is not a Front Door key exchange policy`);
  }
  const groups = policy === "Custom" ? parseFrontDoorGroups(fields["serverTlsGroups"] ?? "") : [];
  if (policy === "Custom" && groups.length === 0) {
    throw new Error("A Custom key exchange policy needs at least one key exchange group");
  }

  const url = `${ARM}${frontDoorChildPath(ctx.subscriptionId, "customDomains", String(resource.externalId ?? ""))}?api-version=${FRONT_DOOR_API_VERSION}`;
  const current = await ctx.get<Record<string, unknown>>(url);
  const props = current["properties"] as Record<string, unknown> | undefined;
  const tls = props?.["tlsSettings"] as Record<string, unknown> | undefined;
  if (!tls?.["certificateType"]) {
    throw new Error("This domain has no HTTPS settings yet, so it has no key exchange policy");
  }
  const { serverTlsGroups: _previous, ...rest } = tls;
  await ctx.patch(url, {
    properties: {
      tlsSettings: {
        ...rest,
        serverTlsGroupPolicy: policy,
        ...(policy === "Custom" ? { serverTlsGroups: groups } : {}),
      },
    },
  });
}
