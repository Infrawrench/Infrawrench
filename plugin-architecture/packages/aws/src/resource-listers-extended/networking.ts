import type { ResourceInstance } from "@infrawrench/plugin-base";
import { ensureArray } from "../xml.js";
import { describeEc2Items, joinIds, type ListerContext } from "../resource-listers.js";
import { collectPages, tokenParam } from "../paginate.js";
import { rethrowUnlessRowUnreadable } from "../aws-errors.js";

/**
 * Every page of an ELBv2 Describe action. `PageSize` is 1-400; the request
 * token is `Marker` but the response names it `NextMarker`, and both the list
 * and the token sit under `<Action>Result` (`parseXml` unwraps only the root).
 */
function describeElbv2(
  ctx: ListerContext,
  action: string,
  listKey: string,
): Promise<Record<string, unknown>[]> {
  return collectPages(async (marker) => {
    const data = await ctx.ec2Query<Record<string, unknown>>(
      "elasticloadbalancing",
      action,
      "2015-12-01",
      { PageSize: "400", ...tokenParam("Marker", marker) },
    );
    const result = (data[`${action}Result`] ?? data) as Record<string, unknown>;
    return {
      items: ensureArray(
        (result[listKey] as Record<string, unknown> | undefined)?.["member"],
      ) as Record<string, unknown>[],
      next: result["NextMarker"],
    };
  });
}

/** How many `DescribeListeners` calls run at once. */
const LISTENER_CONCURRENCY = 5;

/**
 * The TLS policies of a load balancer's HTTPS and TLS listeners, distinct and
 * comma-separated; empty when it has none. `DescribeListeners` takes one load
 * balancer per call, so this is one call per balancer: the policy is what
 * fixes the key exchange groups the balancer offers, which nothing in
 * `DescribeLoadBalancers` says.
 *
 * `undefined` when this credential may not read the listeners, which leaves
 * the field out rather than storing "no TLS listeners".
 */
async function listenerSslPolicies(
  ctx: ListerContext,
  loadBalancerArn: string,
): Promise<string | undefined> {
  try {
    const listeners = await collectPages(async (marker) => {
      const data = await ctx.ec2Query<Record<string, unknown>>(
        "elasticloadbalancing",
        "DescribeListeners",
        "2015-12-01",
        { LoadBalancerArn: loadBalancerArn, PageSize: "400", ...tokenParam("Marker", marker) },
      );
      const result = (data["DescribeListenersResult"] ?? data) as Record<string, unknown>;
      return {
        items: ensureArray(
          (result["Listeners"] as Record<string, unknown> | undefined)?.["member"],
        ) as Record<string, unknown>[],
        next: result["NextMarker"],
      };
    });
    const names = new Set<string>();
    for (const listener of listeners) {
      const policy = String(listener["SslPolicy"] ?? "");
      if (policy) names.add(policy);
    }
    return [...names].sort().join(", ");
  } catch (err) {
    rethrowUnlessRowUnreadable(err);
    return undefined;
  }
}

export async function listALBs(ctx: ListerContext, accountId: string): Promise<ResourceInstance[]> {
  const lbs = await describeElbv2(ctx, "DescribeLoadBalancers", "LoadBalancers");

  // Gateway load balancers have no TLS listeners, so they are not asked.
  const sslPolicies = new Map<string, string | undefined>();
  const withListeners = lbs
    .filter((lb) => String(lb["Type"] ?? "application") !== "gateway")
    .map((lb) => String(lb["LoadBalancerArn"] ?? ""))
    .filter(Boolean);
  for (let i = 0; i < withListeners.length; i += LISTENER_CONCURRENCY) {
    const batch = withListeners.slice(i, i + LISTENER_CONCURRENCY);
    const found = await Promise.all(batch.map((arn) => listenerSslPolicies(ctx, arn)));
    batch.forEach((arn, index) => sslPolicies.set(arn, found[index]));
  }

  return lbs.map((lb) => {
    const name = String(lb["LoadBalancerName"] ?? "");
    const policies = sslPolicies.get(String(lb["LoadBalancerArn"] ?? ""));
    const azs = ensureArray(
      (lb["AvailabilityZones"] as Record<string, unknown> | undefined)?.["member"],
    ) as Record<string, unknown>[];
    const azNames = azs.map((az) => String(az["ZoneName"] ?? "")).join(", ");
    const stateObj = lb["State"] as Record<string, unknown> | undefined;
    // Each availability zone entry names the subnet the load balancer has an
    // interface in, so the subnet links come out of the same payload as the AZs.
    const subnetIds = joinIds(azs.map((az) => az["SubnetId"]));
    const securityGroupIds = joinIds(
      ensureArray((lb["SecurityGroups"] as Record<string, unknown> | undefined)?.["member"]),
    );

    return {
      id: ctx.id(accountId, "alb", name),
      pluginId: "aws",
      resourceTypeId: "alb",
      accountId,
      displayName: name,
      fields: {
        name,
        region: ctx.region,
        type: String(lb["Type"] ?? "application"),
        state: String(stateObj?.["Code"] ?? "active"),
        scheme: String(lb["Scheme"] ?? ""),
        vpcId: String(lb["VpcId"] ?? ""),
        availabilityZones: azNames,
        ipAddressType: String(lb["IpAddressType"] ?? ""),
        subnetIds,
        securityGroupIds,
        // Read by the idle rule: a balancer younger than the lookback window
        // has not had the chance to take traffic.
        createdTime: String(lb["CreatedTime"] ?? ""),
        ...(policies === undefined ? {} : { sslPolicies: policies }),
      },
      resolvedOutputs: {
        dnsName: String(lb["DNSName"] ?? ""),
        loadBalancerArn: String(lb["LoadBalancerArn"] ?? ""),
        canonicalHostedZoneId: String(lb["CanonicalHostedZoneId"] ?? ""),
      },
      secretStates: [],
      externalId: name,
      createdAt: String(lb["CreatedTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

/**
 * Classic Load Balancers (ELB API 2012-06-01). `DescribeLoadBalancers` pages
 * with `Marker`/`NextMarker`; at most 400 per page.
 */
export async function listClassicELBs(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const lbs = await collectPages(async (marker) => {
    const data = await ctx.ec2Query<Record<string, unknown>>(
      "elasticloadbalancing",
      "DescribeLoadBalancers",
      "2012-06-01",
      { PageSize: "400", ...tokenParam("Marker", marker) },
    );
    const result = (data["DescribeLoadBalancersResult"] ?? data) as Record<string, unknown>;
    return {
      items: ensureArray(
        (result["LoadBalancerDescriptions"] as Record<string, unknown> | undefined)?.["member"],
      ) as Record<string, unknown>[],
      next: result["NextMarker"],
    };
  });
  const out: ResourceInstance[] = [];
  for (const lb of lbs) {
    const name = String(lb["LoadBalancerName"] ?? "");
    if (!name) continue;
    const instances = ensureArray(
      (lb["Instances"] as Record<string, unknown> | undefined)?.["member"],
    ) as Record<string, unknown>[];
    const listeners = (
      ensureArray(
        (lb["ListenerDescriptions"] as Record<string, unknown> | undefined)?.["member"],
      ) as Record<string, unknown>[]
    )
      .map((d) => d["Listener"] as Record<string, unknown> | undefined)
      .filter((l): l is Record<string, unknown> => Boolean(l))
      .map(
        (l) =>
          `${String(l["Protocol"] ?? "")}:${String(l["LoadBalancerPort"] ?? "")}` +
          ` → ${String(l["InstanceProtocol"] ?? "")}:${String(l["InstancePort"] ?? "")}`,
      )
      .join(", ");
    out.push({
      id: ctx.id(accountId, "classic-elb", name),
      pluginId: "aws",
      resourceTypeId: "classic-elb",
      accountId,
      displayName: name,
      fields: {
        name,
        region: ctx.region,
        scheme: String(lb["Scheme"] ?? ""),
        vpcId: String(lb["VPCId"] ?? ""),
        availabilityZones: joinIds(
          ensureArray((lb["AvailabilityZones"] as Record<string, unknown> | undefined)?.["member"]),
        ),
        subnetIds: joinIds(
          ensureArray((lb["Subnets"] as Record<string, unknown> | undefined)?.["member"]),
        ),
        securityGroupIds: joinIds(
          ensureArray((lb["SecurityGroups"] as Record<string, unknown> | undefined)?.["member"]),
        ),
        instanceCount: instances.length,
        listeners,
        createdTime: String(lb["CreatedTime"] ?? ""),
      },
      resolvedOutputs: {
        dnsName: String(lb["DNSName"] ?? ""),
        canonicalHostedZoneId: String(lb["CanonicalHostedZoneNameID"] ?? ""),
      },
      secretStates: [],
      externalId: name,
      createdAt: String(lb["CreatedTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    });
  }
  return out;
}

export async function listTargetGroups(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const tgs = await describeElbv2(ctx, "DescribeTargetGroups", "TargetGroups");

  return tgs.map((tg) => {
    const name = String(tg["TargetGroupName"] ?? "");
    // A target group can be attached to more than one load balancer; the
    // ARNs are on the describe response already.
    const loadBalancerArns = joinIds(
      ensureArray((tg["LoadBalancerArns"] as Record<string, unknown> | undefined)?.["member"]),
    );
    return {
      id: ctx.id(accountId, "target-group", name),
      pluginId: "aws",
      resourceTypeId: "target-group",
      accountId,
      displayName: name,
      fields: {
        name,
        region: ctx.region,
        protocol: String(tg["Protocol"] ?? ""),
        port: Number(tg["Port"] ?? 0),
        targetType: String(tg["TargetType"] ?? "instance"),
        vpcId: String(tg["VpcId"] ?? ""),
        healthCheckProtocol: String(tg["HealthCheckProtocol"] ?? ""),
        healthCheckPath: String(tg["HealthCheckPath"] ?? ""),
        healthyThreshold: Number(tg["HealthyThresholdCount"] ?? 0),
        loadBalancerArns,
      },
      resolvedOutputs: {
        targetGroupArn: String(tg["TargetGroupArn"] ?? ""),
      },
      secretStates: [],
      externalId: name,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

export async function listSecurityGroups(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const groups = await describeEc2Items(ctx, "DescribeSecurityGroups", "securityGroupInfo", 1000);

  return groups.map((sg) => {
    const groupId = String(sg["groupId"] ?? "");
    const inboundRules = ensureArray(
      (sg["ipPermissions"] as Record<string, unknown> | undefined)?.["item"],
    );
    const outboundRules = ensureArray(
      (sg["ipPermissionsEgress"] as Record<string, unknown> | undefined)?.["item"],
    );

    return {
      id: ctx.id(accountId, "security-group", groupId),
      pluginId: "aws",
      resourceTypeId: "security-group",
      accountId,
      displayName: String(sg["groupName"] ?? groupId),
      fields: {
        groupId,
        region: ctx.region,
        groupName: String(sg["groupName"] ?? ""),
        description: String(sg["groupDescription"] ?? ""),
        vpcId: String(sg["vpcId"] ?? ""),
        inboundRuleCount: inboundRules.length,
        outboundRuleCount: outboundRules.length,
      },
      resolvedOutputs: { groupId },
      secretStates: [],
      externalId: groupId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

/**
 * A subnet's IPv4 addresses in use against the addresses it can hand out.
 * AWS reserves the first four and the last address of every subnet CIDR
 * (https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html,
 * read 2026-11-23), and DescribeSubnets reports what is left as
 * `availableIpAddressCount`. An IPv6-only subnet (no IPv4 CIDR) gets
 * neither field.
 */
export function subnetIpUsage(
  cidrBlock: string,
  available: unknown,
): { usableIps?: number; usedIps?: number } {
  const prefix = /^\d{1,3}(?:\.\d{1,3}){3}\/(\d{1,2})$/.exec(cidrBlock.trim())?.[1];
  const free = Number(available);
  if (prefix === undefined || available === undefined || available === "" || !Number.isFinite(free))
    return {};
  const bits = Number(prefix);
  if (bits < 16 || bits > 28) return {};
  const usableIps = 2 ** (32 - bits) - 5;
  return { usableIps, usedIps: Math.max(0, usableIps - free) };
}

export async function listSubnets(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const subnets = await describeEc2Items(ctx, "DescribeSubnets", "subnetSet", 1000);

  return subnets.map((sub) => {
    const subnetId = String(sub["subnetId"] ?? "");
    const tagSet = sub["tagSet"] as Record<string, unknown> | undefined;
    const tags = ensureArray(tagSet?.["item"]) as Record<string, unknown>[];
    const nameTag = tags.find((t) => t["key"] === "Name");
    const name = nameTag ? String(nameTag["value"] ?? "") : "";

    return {
      id: ctx.id(accountId, "subnet", subnetId),
      pluginId: "aws",
      resourceTypeId: "subnet",
      accountId,
      displayName: name || subnetId,
      fields: {
        subnetId,
        name,
        region: ctx.region,
        vpcId: String(sub["vpcId"] ?? ""),
        cidrBlock: String(sub["cidrBlock"] ?? ""),
        availabilityZone: String(sub["availabilityZone"] ?? ""),
        state: String(sub["state"] ?? ""),
        availableIps: Number(sub["availableIpAddressCount"] ?? 0),
        ...subnetIpUsage(String(sub["cidrBlock"] ?? ""), sub["availableIpAddressCount"]),
        mapPublicIp: String(sub["mapPublicIpOnLaunch"]) === "true",
      },
      resolvedOutputs: {
        subnetArn: String(sub["subnetArn"] ?? ""),
      },
      secretStates: [],
      externalId: subnetId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

export async function listRouteTables(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // DescribeRouteTables is the odd one out: MaxResults tops out at 100.
  const routeTables = await describeEc2Items(ctx, "DescribeRouteTables", "routeTableSet", 100);

  return routeTables.map((rt) => {
    const routeTableId = String(rt["routeTableId"] ?? "");
    const tagSet = rt["tagSet"] as Record<string, unknown> | undefined;
    const tags = ensureArray(tagSet?.["item"]) as Record<string, unknown>[];
    const nameTag = tags.find((t) => t["key"] === "Name");
    const name = nameTag ? String(nameTag["value"] ?? "") : "";
    const routes = ensureArray(
      (rt["routeSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];
    const associations = ensureArray(
      (rt["associationSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];
    const main = associations.some((assoc) => String(assoc["main"] ?? "") === "true");
    // `routeCount` stays as-is; these name the gateways the routes actually
    // point at. `gatewayId` also carries "local" and `vpce-…` endpoint ids,
    // so only the internet-gateway ids are kept.
    const natGatewayIds = joinIds(routes.map((route) => route["natGatewayId"]));
    const internetGatewayIds = joinIds(
      routes
        .map((route) => String(route["gatewayId"] ?? ""))
        .filter((gatewayId) => gatewayId.startsWith("igw-")),
    );

    return {
      id: ctx.id(accountId, "route-table", routeTableId),
      pluginId: "aws",
      resourceTypeId: "route-table",
      accountId,
      displayName: name || routeTableId,
      fields: {
        routeTableId,
        name,
        region: ctx.region,
        vpcId: String(rt["vpcId"] ?? ""),
        main,
        routeCount: routes.length,
        associationCount: associations.length,
        natGatewayIds,
        internetGatewayIds,
      },
      resolvedOutputs: { routeTableId },
      secretStates: [],
      externalId: routeTableId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

export async function listNATGateways(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const gateways = await describeEc2Items(ctx, "DescribeNatGateways", "natGatewaySet", 1000);

  return gateways.map((nat) => {
    const natGatewayId = String(nat["natGatewayId"] ?? "");
    const addresses = ensureArray(
      (nat["natGatewayAddressSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];
    const addr = addresses[0];

    return {
      id: ctx.id(accountId, "nat-gateway", natGatewayId),
      pluginId: "aws",
      resourceTypeId: "nat-gateway",
      accountId,
      displayName: natGatewayId,
      fields: {
        natGatewayId,
        region: ctx.region,
        state: String(nat["state"] ?? ""),
        subnetId: String(nat["subnetId"] ?? ""),
        vpcId: String(nat["vpcId"] ?? ""),
        connectivityType: String(nat["connectivityType"] ?? "public"),
        publicIp: addr ? String(addr["publicIp"] ?? "") : "",
        privateIp: addr ? String(addr["privateIp"] ?? "") : "",
        // `regional` NAT gateways publish their metrics per AZ (with an
        // AvailabilityZone dimension) and bill a different hour.
        availabilityMode: String(nat["availabilityMode"] ?? "zonal"),
        allocationId: addr ? String(addr["allocationId"] ?? "") : "",
        createdTime: String(nat["createTime"] ?? ""),
      },
      resolvedOutputs: { natGatewayId },
      secretStates: [],
      externalId: natGatewayId,
      createdAt: String(nat["createTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listElasticIPs(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const data = await ctx.ec2<Record<string, unknown>>("DescribeAddresses");
  const addresses = ensureArray(
    (data["addressesSet"] as Record<string, unknown> | undefined)?.["item"],
  ) as Record<string, unknown>[];

  return addresses.map((addr) => {
    const allocationId = String(addr["allocationId"] ?? "");
    const publicIp = String(addr["publicIp"] ?? "");

    return {
      id: ctx.id(accountId, "elastic-ip", allocationId),
      pluginId: "aws",
      resourceTypeId: "elastic-ip",
      accountId,
      displayName: publicIp || allocationId,
      fields: {
        allocationId,
        publicIp,
        region: ctx.region,
        associationId: String(addr["associationId"] ?? ""),
        instanceId: String(addr["instanceId"] ?? ""),
        networkInterfaceId: String(addr["networkInterfaceId"] ?? ""),
        domain: String(addr["domain"] ?? ""),
      },
      resolvedOutputs: { publicIp },
      secretStates: [],
      externalId: allocationId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

export async function listInternetGateways(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const gateways = await describeEc2Items(
    ctx,
    "DescribeInternetGateways",
    "internetGatewaySet",
    1000,
  );

  return gateways.map((igw) => {
    const igwId = String(igw["internetGatewayId"] ?? "");
    const attachments = ensureArray(
      (igw["attachmentSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];
    const attachment = attachments[0];

    return {
      id: ctx.id(accountId, "internet-gateway", igwId),
      pluginId: "aws",
      resourceTypeId: "internet-gateway",
      accountId,
      displayName: igwId,
      fields: {
        internetGatewayId: igwId,
        region: ctx.region,
        vpcId: attachment ? String(attachment["vpcId"] ?? "") : "",
        state: attachment ? String(attachment["state"] ?? "") : "detached",
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: igwId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}
