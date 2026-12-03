import type { ResourceInstance } from "@infrawrench/plugin-base";
import type { CloudflareApi } from "./shared.js";
import { refusedBesideAnswer, withAuthErrorHint } from "./shared.js";
import { buildZoneSettingDescriptors, coerceZoneSettingValue } from "./zone-settings-meta.js";
import type { Zone } from "cloudflare/resources/zones/zones";

/**
 * The zone's origin compliance requirements (`fips`, `pqh`), sorted and
 * comma-separated, or `none` when the zone sets none. `pqh` makes Cloudflare
 * accept only hybrid post-quantum key agreement with the origin; with none
 * set it offers hybrid and classical and takes what the origin supports.
 * https://developers.cloudflare.com/ssl/origin-configuration/automatic-key-exchange/
 *
 * One request per zone, since the setting is not on the zone. `undefined`
 * when this token may not read zone settings, which leaves the field out
 * rather than storing an answer nobody gave. A throttle or an outage throws,
 * like any other read the zone list depends on.
 */
async function originTlsCompliance(
  api: CloudflareApi,
  zoneId: string,
): Promise<string | undefined> {
  let raw: unknown;
  try {
    raw = await api.cf.get<unknown, unknown>(
      `/zones/${zoneId}/settings/origin_tls_compliance_modes`,
    );
  } catch (err) {
    if (!refusedBesideAnswer(err)) throw err;
    return undefined;
  }
  // The raw helper may hand back the envelope or the unwrapped setting.
  const setting = (raw as { result?: unknown } | null)?.result ?? raw;
  const value = (setting as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) return undefined;
  const modes = value.map((mode) => String(mode)).sort();
  return modes.length > 0 ? modes.join(", ") : "none";
}

function mapZone(
  api: CloudflareApi,
  z: Zone,
  accountId: string,
  originCompliance?: string,
): ResourceInstance {
  const nameservers = Array.isArray(z.name_servers) ? z.name_servers.join(", ") : "";
  // Cache account ID from zone data
  if (z.account?.id && !api.cfAccountId) {
    api.cfAccountId = z.account.id;
  }
  return {
    id: `${accountId}:zone:${z.id}`,
    pluginId: "cloudflare",
    resourceTypeId: "zone",
    accountId,
    displayName: z.name,
    fields: {
      name: z.name,
      status: String(z.status ?? ""),
      plan: String(z.plan?.name ?? "Free"),
      nameservers,
      type: String(z.type ?? "full"),
      paused: Boolean(z.paused),
      ...(originCompliance === undefined ? {} : { originTlsCompliance: originCompliance }),
    },
    resolvedOutputs: {
      zoneId: z.id,
      nameservers,
    },
    secretStates: [],
    externalId: z.id,
    createdAt: String(z.created_on ?? new Date().toISOString()),
    updatedAt: String(z.modified_on ?? new Date().toISOString()),
  };
}

export async function listZones(
  api: CloudflareApi,
  accountId: string,
): Promise<ResourceInstance[]> {
  return withAuthErrorHint(
    async () => {
      const out: ResourceInstance[] = [];
      for (const z of await api.listZones()) {
        out.push(mapZone(api, z, accountId, await originTlsCompliance(api, z.id)));
      }
      return out;
    },
    "zones",
    "Zone · Zone:Read",
  );
}

export async function getZone(
  api: CloudflareApi,
  externalId: string,
  accountId: string,
): Promise<ResourceInstance> {
  const zone = await api.cf.zones.get({ zone_id: externalId });
  return mapZone(api, zone, accountId, await originTlsCompliance(api, externalId));
}

export async function createZone(
  api: CloudflareApi,
  accountId: string,
  fields: Record<string, string>,
): Promise<ResourceInstance> {
  const cfAccountId = await api.getAccountId();
  const zone = await api.cf.zones.create({
    account: { id: cfAccountId },
    name: fields["name"] ?? "",
    type: "full",
  });
  return mapZone(api, zone, accountId);
}

export async function deleteZone(api: CloudflareApi, externalId: string): Promise<void> {
  await api.cf.zones.delete({ zone_id: externalId });
}

/**
 * Enable or disable DNSSEC for a zone (`PATCH /zones/{id}/dnssec` with
 * `status: active | disabled`). After enabling, the user must add the returned
 * DS record at their domain registrar to complete activation.
 */
export async function setDnssec(
  api: CloudflareApi,
  zoneId: string,
  enabled: boolean,
): Promise<void> {
  await withAuthErrorHint(
    () => api.cf.dns.dnssec.edit({ zone_id: zoneId, status: enabled ? "active" : "disabled" }),
    "DNSSEC",
    "Zone · DNS:Edit",
  );
}

/**
 * Purge the entire cache for a zone (`POST /zones/{id}/purge_cache` with
 * `purge_everything`). Mirrors the dashboard's "Purge Everything" button.
 */
export async function purgeCacheEverything(api: CloudflareApi, zoneId: string): Promise<void> {
  await withAuthErrorHint(
    () =>
      api.cf.cache.purge({ zone_id: zoneId, purge_everything: true } as Parameters<
        typeof api.cf.cache.purge
      >[0]),
    "cache purge",
    "Zone · Cache Purge:Purge",
  );
}

export async function getZoneManifest(api: CloudflareApi, externalId: string): Promise<string> {
  // The SDK only exposes per-setting `get`/`edit`. Fetching the full settings
  // collection in one call is much cheaper, so we use the generic raw helper.
  // Tokens scoped to DNS-only routinely lack Zone Settings:Read (Cloudflare
  // error 9109), so surface the friendly scope hint instead of a raw 403 body.
  //
  // The host renders a settings *form* (settingsEditor capability), so we return
  // `{ settings: SettingDescriptor[] }`: labeled controls rather than raw JSON.
  const raw = await withAuthErrorHint(
    () => api.cf.get<unknown, unknown>(`/zones/${externalId}/settings`),
    "zone settings",
    "Zone · Zone Settings:Read",
  );
  // The raw helper may hand back the full envelope ({ result: [...] }) or the
  // unwrapped array depending on SDK version; accept both.
  const list = Array.isArray(raw)
    ? (raw as unknown[])
    : Array.isArray((raw as { result?: unknown })?.result)
      ? (raw as { result: unknown[] }).result
      : [];
  const settings = buildZoneSettingDescriptors(
    list as Parameters<typeof buildZoneSettingDescriptors>[0],
  );
  return JSON.stringify({ settings });
}

export async function applyZoneManifest(
  api: CloudflareApi,
  externalId: string,
  manifest: string,
): Promise<void> {
  // The settings form sends back a JSON array of changed { id, value } pairs.
  const changed = JSON.parse(manifest) as Array<{ id: string; value: string }>;
  if (!Array.isArray(changed))
    throw new Error("Zone settings must be an array of {id, value} objects");
  await withAuthErrorHint(
    async () => {
      for (const setting of changed) {
        await api.cf.zones.settings.edit(setting.id, {
          zone_id: externalId,
          // Coerce the string value back to the type CF expects per setting,
          // then cast through unknown (the SDK exposes a per-setting union).
          value: coerceZoneSettingValue(setting.id, setting.value),
        } as Parameters<typeof api.cf.zones.settings.edit>[1]);
      }
    },
    "zone settings",
    "Zone · Zone Settings:Edit",
  );
}
