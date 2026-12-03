import { reportUnreadListPart, type ResourceInstance } from "@infrawrench/plugin-base";
import { isAccessRefused, isArmDeniedOrGone, mapBounded, ReadBudget } from "../arm-list.js";
import {
  FRONT_DOOR_API_VERSION,
  FRONT_DOOR_DEFAULT_GROUP_POLICY,
  frontDoorEffectiveGroups,
} from "../front-door-tls.js";
import { ARM, extractResourceGroup, listAllPages, type ListerContext } from "./shared.js";

type Row = Record<string, unknown>;

function profilesUrl(ctx: ListerContext): string {
  return `${ARM}/subscriptions/${ctx.subscriptionId}/providers/Microsoft.Cdn/profiles?api-version=${FRONT_DOOR_API_VERSION}`;
}

/**
 * `Microsoft.Cdn/profiles` also holds the classic CDN products. Front Door
 * Standard and Premium are the two `*_AzureFrontDoor` SKUs.
 */
function isFrontDoor(profile: Row): boolean {
  const sku = profile["sku"] as Row | undefined;
  return /_AzureFrontDoor$/i.test(String(sku?.["name"] ?? ""));
}

export async function listFrontDoorProfiles(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const profiles = await listAllPages(ctx, profilesUrl(ctx));
  return profiles.filter(isFrontDoor).map((profile) => {
    const name = String(profile["name"] ?? "");
    const azureId = String(profile["id"] ?? "");
    const rg = extractResourceGroup(azureId);
    const props = profile["properties"] as Row | undefined;
    const sku = profile["sku"] as Row | undefined;
    const timeout = props?.["originResponseTimeoutSeconds"];
    return {
      id: ctx.id(accountId, "azure-front-door", `${rg}/${name}`),
      pluginId: "azure",
      resourceTypeId: "azure-front-door",
      accountId,
      displayName: name,
      fields: {
        name,
        resourceGroup: rg,
        sku: String(sku?.["name"] ?? ""),
        provisioningState: String(props?.["provisioningState"] ?? ""),
        resourceState: String(props?.["resourceState"] ?? ""),
        originResponseTimeoutSeconds: typeof timeout === "number" ? timeout : "",
      },
      resolvedOutputs: {
        frontDoorId: String(props?.["frontDoorId"] ?? ""),
        resourceId: azureId,
      },
      secretStates: [],
      externalId: `${rg}/${name}`,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

/** Every child of one kind (`afdEndpoints`, `customDomains`) under every Front Door profile. */
async function listProfileChildren(
  ctx: ListerContext,
  accountId: string,
  typeId: string,
  collection: string,
  map: (rg: string, profileName: string, child: Row) => ResourceInstance,
): Promise<ResourceInstance[]> {
  const url = profilesUrl(ctx);
  const budget = new ReadBudget();
  const reader = budget.reader(ctx);
  const profiles = (await listAllPages(reader, url)).filter(isFrontDoor);
  const place = { vendor: "Azure", path: new URL(url).pathname };

  const perProfile = await mapBounded(profiles, async (profile) => {
    const profileName = String(profile["name"] ?? "");
    const profileId = String(profile["id"] ?? "");
    const rg = extractResourceGroup(profileId);
    try {
      const children = await budget.rows(
        () =>
          listAllPages(
            reader,
            `${ARM}${profileId}/${collection}?api-version=${FRONT_DOOR_API_VERSION}`,
          ),
        place,
        profiles.length,
      );
      return children.map((child) => map(rg, profileName, child));
    } catch (err) {
      // A profile deleted since the list above took its children with it. One
      // this principal can't read still has them: they keep their stored rows.
      if (!isArmDeniedOrGone(err)) throw err;
      if (isAccessRefused(err)) {
        const prefix = ctx.id(accountId, typeId, `${rg}/${profileName}/`);
        if (!reportUnreadListPart({ idPrefixes: [prefix] })) throw err;
      }
      return [];
    }
  });
  return perProfile.flat();
}

export async function listFrontDoorEndpoints(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const typeId = "azure-front-door-endpoint";
  return listProfileChildren(ctx, accountId, typeId, "afdEndpoints", (rg, profileName, row) => {
    const name = String(row["name"] ?? "");
    const props = row["properties"] as Row | undefined;
    const externalId = `${rg}/${profileName}/${name}`;
    return {
      id: ctx.id(accountId, typeId, externalId),
      pluginId: "azure",
      resourceTypeId: typeId,
      accountId,
      displayName: `${profileName}/${name}`,
      fields: {
        name,
        profileName,
        resourceGroup: rg,
        enabledState: String(props?.["enabledState"] ?? ""),
        provisioningState: String(props?.["provisioningState"] ?? ""),
        deploymentStatus: String(props?.["deploymentStatus"] ?? ""),
        // Not a property of the endpoint: Azure documents that default
        // domains always use Standard and cannot be changed.
        serverTlsGroupPolicy: FRONT_DOOR_DEFAULT_GROUP_POLICY,
        serverTlsGroups: frontDoorEffectiveGroups(FRONT_DOOR_DEFAULT_GROUP_POLICY, undefined),
      },
      resolvedOutputs: {
        hostName: String(props?.["hostName"] ?? ""),
        resourceId: String(row["id"] ?? ""),
      },
      secretStates: [],
      externalId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

export function mapFrontDoorDomain(
  ctx: Pick<ListerContext, "id" | "now">,
  accountId: string,
  rg: string,
  profileName: string,
  row: Row,
): ResourceInstance {
  const typeId = "azure-front-door-domain";
  const name = String(row["name"] ?? "");
  const props = row["properties"] as Row | undefined;
  const tls = props?.["tlsSettings"] as Row | undefined;
  // A domain that never chose a policy sends none, and runs on Standard:
  // "Custom domains use Standard unless you select another policy."
  const policy = String(tls?.["serverTlsGroupPolicy"] || FRONT_DOOR_DEFAULT_GROUP_POLICY);
  const hostName = String(props?.["hostName"] ?? "");
  const externalId = `${rg}/${profileName}/${name}`;
  return {
    id: ctx.id(accountId, typeId, externalId),
    pluginId: "azure",
    resourceTypeId: typeId,
    accountId,
    displayName: hostName || `${profileName}/${name}`,
    fields: {
      name,
      profileName,
      resourceGroup: rg,
      domainValidationState: String(props?.["domainValidationState"] ?? ""),
      provisioningState: String(props?.["provisioningState"] ?? ""),
      deploymentStatus: String(props?.["deploymentStatus"] ?? ""),
      certificateType: String(tls?.["certificateType"] ?? ""),
      minimumTlsVersion: String(tls?.["minimumTlsVersion"] ?? ""),
      cipherSuiteSetType: String(tls?.["cipherSuiteSetType"] ?? ""),
      serverTlsGroupPolicy: policy,
      serverTlsGroups: frontDoorEffectiveGroups(policy, tls?.["serverTlsGroups"]),
    },
    resolvedOutputs: { hostName, resourceId: String(row["id"] ?? "") },
    secretStates: [],
    externalId,
    createdAt: ctx.now(),
    updatedAt: ctx.now(),
  };
}

export async function listFrontDoorDomains(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  return listProfileChildren(
    ctx,
    accountId,
    "azure-front-door-domain",
    "customDomains",
    (rg, profileName, row) => mapFrontDoorDomain(ctx, accountId, rg, profileName, row),
  );
}
