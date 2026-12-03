import { rethrowIncompleteList, type ResourceInstance } from "@infrawrench/plugin-base";
import { Sha256 } from "@aws-crypto/sha256-js";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";
import { ensureArray } from "./xml.js";
import { collectPages, queryString, tokenParam } from "./paginate.js";
import { EC2_SSH_WORLD_OPEN } from "./constants.js";
import type { AwsCredentials } from "./auth.js";
import { ec2SshUsernameFromImageName } from "./ssh-username.js";
import { rdsInstanceClassVcpus } from "./extended-support.js";
import { rethrowUnlessRowUnreadable, UnreadableRows } from "./aws-errors.js";

export interface ListerContext {
  ec2<T>(action: string, params?: Record<string, string>): Promise<T>;
  json<T>(service: string, target: string, body: Record<string, unknown>): Promise<T>;
  jsonGet<T>(service: string, path: string): Promise<T>;
  /** REST-JSON POST/GET with a path (Batch /v1/*, MQ /v1/*, …). */
  restJson<T>(
    service: string,
    path: string,
    body?: Record<string, unknown>,
    method?: "POST" | "GET",
  ): Promise<T>;
  /** Make an XML Query API call for non-EC2 services (ELBv2, AutoScaling, Redshift, CloudFormation, RDS, IAM, etc.) */
  ec2Query<T>(
    service: string,
    action: string,
    version: string,
    params?: Record<string, string>,
  ): Promise<T>;
  /** Make a signed XML GET request to a service path (e.g. S3 ListBuckets) */
  xmlGet<T>(service: string, path?: string): Promise<T>;
  id(accountId: string, typeId: string, externalId: string): string;
  now(): string;
  region: string;
  /**
   * AWS credentials for this account. Used by EKS kubeconfig generation to
   * embed an `env:` block in the exec credential plugin so the spawned `aws`
   * CLI uses Infrawrench's creds instead of whatever the host machine's
   * AWS_PROFILE / `~/.aws/config` points at (which often includes an
   * assume-role the user isn't authorized for).
   */
  creds: AwsCredentials;
}

/**
 * Flatten a provider id list into the comma-joined form the dependency graph
 * splits back apart (one edge per element). Blank entries are dropped so a
 * partially-populated payload can't contribute an empty token.
 */
export function joinIds(values: unknown[]): string {
  return values
    .map((v) => String(v ?? "").trim())
    .filter((v) => v.length > 0)
    .join(", ");
}

/**
 * The `sg-…` ids inside an RDS-family `VpcSecurityGroups` container. Shared by
 * DB instances, Aurora/DocumentDB/Neptune clusters: they all come off the same
 * RDS control plane and use the `VpcSecurityGroupMembership` member tag.
 */
export function rdsSecurityGroupIds(entity: Record<string, unknown>): string {
  const container = entity["VpcSecurityGroups"] as Record<string, unknown> | undefined;
  const members = ensureArray(container?.["VpcSecurityGroupMembership"]) as Record<
    string,
    unknown
  >[];
  return joinIds(members.map((m) => m["VpcSecurityGroupId"]));
}

/**
 * Every `<item>` of an EC2 Describe action's `<setKey>`, across all pages.
 * EC2 pages with `MaxResults`/`NextToken` and returns the next token as a
 * lowercase `nextToken` directly under the response root; a page may hold
 * fewer than `MaxResults` items (even none) while a token is still present.
 * `MaxResults` cannot be combined with an id list (`InstanceId.N`, ...).
 */
export function describeEc2Items(
  ctx: ListerContext,
  action: string,
  setKey: string,
  maxResults: number,
): Promise<Record<string, unknown>[]> {
  return collectPages(async (nextToken) => {
    const data = await ctx.ec2<Record<string, unknown>>(action, {
      MaxResults: String(maxResults),
      ...tokenParam("NextToken", nextToken),
    });
    return {
      items: ensureArray((data[setKey] as Record<string, unknown> | undefined)?.["item"]) as Record<
        string,
        unknown
      >[],
      next: data["nextToken"],
    };
  });
}

export async function listEC2Instances(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const reservations = await describeEc2Items(ctx, "DescribeInstances", "reservationSet", 1000);

  // Batch-resolve AMI names so we can derive SSH usernames from vendor
  // conventions. One DescribeImages call covers all distinct AMI IDs across
  // the reservations rather than per-instance.
  const imageIds = new Set<string>();
  for (const reservation of reservations) {
    const instances = ensureArray(
      (reservation["instancesSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];
    for (const inst of instances) {
      const imageId = String(inst["imageId"] ?? "");
      if (imageId) imageIds.add(imageId);
    }
  }
  const amiNameByImageId = new Map<string, string>();
  if (imageIds.size > 0) {
    try {
      // An id list can't be paged with MaxResults; AWS advises at most 1,000
      // ids per call instead, so large fleets go in chunks.
      const ids = [...imageIds];
      for (let start = 0; start < ids.length; start += 1000) {
        const params: Record<string, string> = {};
        ids.slice(start, start + 1000).forEach((id, i) => {
          params[`ImageId.${i + 1}`] = id;
        });
        const imagesData = await ctx.ec2<Record<string, unknown>>("DescribeImages", params);
        const imagesSet = imagesData["imagesSet"] as Record<string, unknown> | undefined;
        for (const img of ensureArray(imagesSet?.["item"]) as Record<string, unknown>[]) {
          const id = String(img["imageId"] ?? "");
          const name = String(img["name"] ?? img["description"] ?? "");
          if (id) amiNameByImageId.set(id, name);
        }
      }
    } catch (err) {
      rethrowIncompleteList(err);
      // DescribeImages permission missing or rate-limited: proceed without
      // username resolution. The empty fallback path is harmless.
    }
  }

  // Cross-reference security groups so we can flag whether SSH (TCP/22) is
  // reachable per the SG rules. The #1 cause of "ssh times out" is a missing
  // inbound rule on port 22, so surfacing this on the instance directly
  // saves the user from clicking through to each SG to find out.
  const sshCidrsByGroupId = new Map<string, string[]>();
  try {
    const sgs = await describeEc2Items(ctx, "DescribeSecurityGroups", "securityGroupInfo", 1000);
    for (const sg of sgs) {
      const gid = String(sg["groupId"] ?? "");
      if (!gid) continue;
      const rules = ensureArray(
        (sg["ipPermissions"] as Record<string, unknown> | undefined)?.["item"],
      ) as Record<string, unknown>[];
      const cidrs: string[] = [];
      for (const rule of rules) {
        const proto = String(rule["ipProtocol"] ?? "");
        const fromPort = Number(rule["fromPort"] ?? -1);
        const toPort = Number(rule["toPort"] ?? -1);
        // `-1` means "all protocols / all ports" (AWS encodes this in
        // ipProtocol="-1"). Otherwise check the port range covers 22.
        const allPorts = proto === "-1";
        const tcp22 = proto === "tcp" && fromPort <= 22 && toPort >= 22;
        if (!allPorts && !tcp22) continue;
        const ranges = ensureArray(
          (rule["ipRanges"] as Record<string, unknown> | undefined)?.["item"],
        ) as Record<string, unknown>[];
        for (const r of ranges) {
          const cidr = String(r["cidrIp"] ?? "");
          if (cidr) cidrs.push(cidr);
        }
        // IPv6: same shape under a different key.
        const ranges6 = ensureArray(
          (rule["ipv6Ranges"] as Record<string, unknown> | undefined)?.["item"],
        ) as Record<string, unknown>[];
        for (const r of ranges6) {
          const cidr = String(r["cidrIpv6"] ?? "");
          if (cidr) cidrs.push(cidr);
        }
      }
      sshCidrsByGroupId.set(gid, cidrs);
    }
  } catch (err) {
    rethrowIncompleteList(err);
    // SG describe failed (permission, throttle, …); SSH summary just won't
    // include the rule context.
  }

  const results: ResourceInstance[] = [];
  for (const reservation of reservations) {
    const instances = ensureArray(
      (reservation["instancesSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];

    for (const inst of instances) {
      const instanceId = String(inst["instanceId"] ?? "");
      const state = String(
        (inst["instanceState"] as Record<string, unknown> | undefined)?.["name"] ?? "",
      );

      const tagSet = inst["tagSet"] as Record<string, unknown> | undefined;
      const tags = ensureArray(tagSet?.["item"]) as Record<string, unknown>[];
      const nameTag = tags.find((t) => t["key"] === "Name");
      const name = nameTag ? String(nameTag["value"] ?? "") : "";

      const publicIp = String(inst["ipAddress"] ?? "");
      const privateIp = String(inst["privateIpAddress"] ?? "");
      const publicDns = String(inst["dnsName"] ?? "");

      // Security group membership comes back on the instance under
      // groupSet.item[].groupId (different from `securityGroups` which only
      // appears on EC2-Classic instances).
      const groupSet = inst["groupSet"] as Record<string, unknown> | undefined;
      const sgIds = (ensureArray(groupSet?.["item"]) as Record<string, unknown>[])
        .map((g) => String(g["groupId"] ?? ""))
        .filter((id) => id.length > 0);

      const sshCidrs = new Set<string>();
      for (const sgId of sgIds) {
        for (const cidr of sshCidrsByGroupId.get(sgId) ?? []) sshCidrs.add(cidr);
      }
      let sshAccess: string;
      if (sshCidrs.size === 0) {
        sshAccess =
          "⚠ Port 22 not exposed by any attached security group, so SSH will time out. Add an inbound rule for TCP/22.";
      } else if (sshCidrs.has("0.0.0.0/0") || sshCidrs.has("::/0")) {
        sshAccess = EC2_SSH_WORLD_OPEN;
      } else {
        const list = [...sshCidrs].slice(0, 4).join(", ");
        sshAccess = `Port 22 open from ${list}${sshCidrs.size > 4 ? ` (+${sshCidrs.size - 4} more)` : ""}.`;
      }

      results.push({
        id: ctx.id(accountId, "ec2-instance", instanceId),
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
        accountId,
        displayName: name || instanceId,
        fields: {
          name,
          instanceId,
          region: ctx.region,
          instanceType: String(inst["instanceType"] ?? ""),
          availabilityZone: String(
            (inst["placement"] as Record<string, unknown> | undefined)?.["availabilityZone"] ?? "",
          ),
          state,
          imageId: String(inst["imageId"] ?? ""),
          vpcId: String(inst["vpcId"] ?? ""),
          subnetId: String(inst["subnetId"] ?? ""),
          securityGroupIds: sgIds.join(", "),
          sshAccess,
          sshUsername: ec2SshUsernameFromImageName(
            amiNameByImageId.get(String(inst["imageId"] ?? "")) ?? "",
          ),
        },
        resolvedOutputs: { publicIp, privateIp, publicDns },
        secretStates: [],
        externalId: instanceId,
        createdAt: String(inst["launchTime"] ?? ctx.now()),
        updatedAt: ctx.now(),
      });
    }
  }
  return results;
}

export async function listEBSVolumes(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const volumes = await describeEc2Items(ctx, "DescribeVolumes", "volumeSet", 500);

  return volumes.map((vol) => {
    const volumeId = String(vol["volumeId"] ?? "");
    const attachments = ensureArray(
      (vol["attachmentSet"] as Record<string, unknown> | undefined)?.["item"],
    ) as Record<string, unknown>[];
    const attachedTo = attachments[0] ? String(attachments[0]["instanceId"] ?? "") : "";

    const tagSet = vol["tagSet"] as Record<string, unknown> | undefined;
    const tags = ensureArray(tagSet?.["item"]) as Record<string, unknown>[];
    const nameTag = tags.find((t) => t["key"] === "Name");
    const name = nameTag ? String(nameTag["value"] ?? "") : "";

    return {
      id: ctx.id(accountId, "ebs-volume", volumeId),
      pluginId: "aws",
      resourceTypeId: "ebs-volume",
      accountId,
      displayName: name || volumeId,
      fields: {
        volumeId,
        region: ctx.region,
        availabilityZone: String(vol["availabilityZone"] ?? ""),
        sizeGb: Number(vol["size"] ?? 0),
        volumeType: String(vol["volumeType"] ?? ""),
        state: String(vol["status"] ?? ""),
        encrypted: String(vol["encrypted"]) === "true",
        attachedTo,
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: volumeId,
      createdAt: String(vol["createTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listVPCs(ctx: ListerContext, accountId: string): Promise<ResourceInstance[]> {
  const vpcs = await describeEc2Items(ctx, "DescribeVpcs", "vpcSet", 1000);

  return vpcs.map((vpc) => {
    const vpcId = String(vpc["vpcId"] ?? "");
    const tagSet = vpc["tagSet"] as Record<string, unknown> | undefined;
    const tags = ensureArray(tagSet?.["item"]) as Record<string, unknown>[];
    const nameTag = tags.find((t) => t["key"] === "Name");
    const name = nameTag ? String(nameTag["value"] ?? "") : "";

    return {
      id: ctx.id(accountId, "vpc", vpcId),
      pluginId: "aws",
      resourceTypeId: "vpc",
      accountId,
      displayName: name || vpcId,
      fields: {
        vpcId,
        name,
        region: ctx.region,
        cidrBlock: String(vpc["cidrBlock"] ?? ""),
        state: String(vpc["state"] ?? ""),
        isDefault: String(vpc["isDefault"]) === "true",
        tenancy: String(vpc["instanceTenancy"] ?? ""),
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: vpcId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

/**
 * Generate an EKS auth token by presigning an STS GetCallerIdentity request
 * with an `x-k8s-aws-id` header. This is what `aws eks get-token` produces
 * under the hood: doing it in-process means we don't have to invoke the AWS
 * CLI (which the host's user-level profile / assume-role config would hijack)
 * and don't need it installed on the host at all.
 *
 * Tokens are valid for 14 minutes; the lister refreshes the kubeconfig on
 * each poll cycle so resolvedOutputs always carries a fresh one.
 */
async function generateEksToken(
  creds: AwsCredentials,
  clusterName: string,
  region: string,
): Promise<string> {
  const signer = new SignatureV4({
    service: "sts",
    region,
    credentials: {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      ...(creds.sessionToken ? { sessionToken: creds.sessionToken } : {}),
    },
    sha256: Sha256,
  });
  const request = new HttpRequest({
    method: "GET",
    protocol: "https:",
    hostname: `sts.${region}.amazonaws.com`,
    path: "/",
    query: { Action: "GetCallerIdentity", Version: "2011-06-15" },
    headers: {
      host: `sts.${region}.amazonaws.com`,
      "x-k8s-aws-id": clusterName,
    },
  });
  const signed = await signer.presign(request, {
    expiresIn: 60,
    signableHeaders: new Set(["host", "x-k8s-aws-id"]),
  });
  const queryString = new URLSearchParams(signed.query as Record<string, string>).toString();
  const fullUrl = `${signed.protocol}//${signed.hostname}${signed.path}?${queryString}`;
  return `k8s-aws-v1.${toBase64Url(fullUrl)}`;
}

/** base64url without padding: works in both Node (Buffer) and browser (btoa) hosts. */
function toBase64Url(input: string): string {
  let b64: string;
  if (typeof Buffer !== "undefined") {
    b64 = Buffer.from(input, "utf8").toString("base64");
  } else {
    // btoa requires Latin-1; encode UTF-8 bytes first
    const bytes = new TextEncoder().encode(input);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    b64 = btoa(bin);
  }
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Build a kubeconfig YAML for an EKS cluster. Embeds a presigned STS token
 * directly so consumers don't need the AWS CLI and aren't subject to the
 * host's AWS_PROFILE / shared config.
 */
async function buildEksKubeconfig(
  clusterName: string,
  endpoint: string,
  caData: string,
  region: string,
  creds: AwsCredentials,
): Promise<string> {
  const token = await generateEksToken(creds, clusterName, region);
  return [
    "apiVersion: v1",
    "kind: Config",
    "clusters:",
    `- name: ${clusterName}`,
    "  cluster:",
    `    server: ${endpoint}`,
    `    certificate-authority-data: ${caData}`,
    "contexts:",
    `- name: ${clusterName}`,
    "  context:",
    `    cluster: ${clusterName}`,
    `    user: ${clusterName}`,
    "current-context: " + clusterName,
    "users:",
    `- name: ${clusterName}`,
    "  user:",
    `    token: ${token}`,
  ].join("\n");
}

export async function listEKSClusters(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const clusterNames = await collectPages(async (nextToken) => {
    const page = await ctx.jsonGet<{ clusters?: string[]; nextToken?: string | null }>(
      "eks",
      `/clusters${queryString({ maxResults: 100, nextToken })}`,
    );
    return { items: page.clusters ?? [], next: page.nextToken };
  });
  const results: ResourceInstance[] = [];
  const unreadable = new UnreadableRows();

  for (const name of clusterNames) {
    try {
      const detail = await ctx.jsonGet<{ cluster: Record<string, unknown> }>(
        "eks",
        `/clusters/${encodeURIComponent(name)}`,
      );
      const c = detail.cluster;
      const endpoint = String(c["endpoint"] ?? "");
      const caData = String(
        (c["certificateAuthority"] as Record<string, unknown> | undefined)?.["data"] ?? "",
      );
      // The VPC placement is already in the DescribeCluster payload: keeping
      // it means the graph can draw the cluster into its network without a
      // second call.
      const vpcConfig = c["resourcesVpcConfig"] as Record<string, unknown> | undefined;

      // Fetch managed node groups so we can surface instance type, disk size, and node count
      let nodeGroupCount = 0;
      let totalNodeCount = 0;
      let maxNodeCount = 0;
      let instanceTypesSet = new Set<string>();
      let diskSizeGb = 0;
      try {
        const ngNames = await collectPages(async (nextToken) => {
          const page = await ctx.jsonGet<{ nodegroups?: string[]; nextToken?: string | null }>(
            "eks",
            `/clusters/${encodeURIComponent(name)}/node-groups${queryString({ maxResults: 100, nextToken })}`,
          );
          return { items: page.nodegroups ?? [], next: page.nextToken };
        });
        nodeGroupCount = ngNames.length;
        for (const ngName of ngNames) {
          try {
            const ngDetail = await ctx.jsonGet<{ nodegroup: Record<string, unknown> }>(
              "eks",
              `/clusters/${encodeURIComponent(name)}/node-groups/${encodeURIComponent(ngName)}`,
            );
            const ng = ngDetail.nodegroup;
            const scaling = (ng["scalingConfig"] as Record<string, unknown> | undefined) ?? {};
            totalNodeCount += Number(scaling["desiredSize"] ?? 0);
            maxNodeCount += Number(scaling["maxSize"] ?? 0);
            const types = (ng["instanceTypes"] as string[] | undefined) ?? [];
            for (const t of types) instanceTypesSet.add(t);
            if (!diskSizeGb) diskSizeGb = Number(ng["diskSize"] ?? 0);
          } catch (err) {
            rethrowUnlessRowUnreadable(err);
            // Skip node groups we can't describe
          }
        }
      } catch (err) {
        rethrowUnlessRowUnreadable(err);
        // No permission to list node groups: leave fields empty
      }

      // Don't let kubeconfig generation hide the cluster from the list: the
      // cluster might still be useful even without a working kubeconfig (e.g.
      // when SignatureV4 / Buffer aren't available in the host runtime).
      let kubeconfig = "";
      try {
        kubeconfig = await buildEksKubeconfig(name, endpoint, caData, ctx.region, ctx.creds);
      } catch (err) {
        console.error(`[eks] kubeconfig generation failed for ${name}:`, err);
      }

      results.push({
        id: ctx.id(accountId, "eks-cluster", name),
        pluginId: "aws",
        resourceTypeId: "eks-cluster",
        accountId,
        displayName: name,
        fields: {
          name,
          region: ctx.region,
          version: String(c["version"] ?? ""),
          status: String(c["status"] ?? ""),
          platformVersion: String(c["platformVersion"] ?? ""),
          supportType: String(
            (c["upgradePolicy"] as Record<string, unknown> | undefined)?.["supportType"] ?? "",
          ),
          roleArn: String(c["roleArn"] ?? ""),
          nodeGroupCount,
          nodeCount: totalNodeCount,
          // Sum of each managed node group's `scalingConfig.maxSize`: the
          // most nodes the groups can scale to. Absent when none were read.
          ...(maxNodeCount > 0 ? { maxNodeCount } : {}),
          // `controlPlaneScalingConfig.tier`; a cluster that has never opted
          // into Provisioned Control Plane runs in Standard mode:
          // https://docs.aws.amazon.com/eks/latest/userguide/eks-provisioned-control-plane.html
          // (read 2026-11-23).
          controlPlaneTier: String(
            (c["controlPlaneScalingConfig"] as Record<string, unknown> | undefined)?.["tier"] ??
              "standard",
          ),
          instanceTypes: Array.from(instanceTypesSet).join(", "),
          diskSizeGb,
          vpcId: String(vpcConfig?.["vpcId"] ?? ""),
          subnetIds: joinIds((vpcConfig?.["subnetIds"] as string[] | undefined) ?? []),
          securityGroupIds: joinIds(
            (vpcConfig?.["securityGroupIds"] as string[] | undefined) ?? [],
          ),
          clusterSecurityGroupId: String(vpcConfig?.["clusterSecurityGroupId"] ?? ""),
        },
        resolvedOutputs: {
          endpoint,
          certificateAuthority: caData,
          kubeconfig,
        },
        secretStates: [],
        externalId: name,
        createdAt: String(c["createdAt"] ?? ctx.now()),
        updatedAt: ctx.now(),
      });
    } catch (err) {
      unreadable.note(err);
      // Skip clusters we can't describe (permission issues), but log so the
      // operator can tell the difference between "no cluster" and "described
      // but threw downstream".
      console.error(`[eks] failed to describe cluster ${name}:`, err);
    }
  }
  unreadable.reportIfEveryRowRefused(clusterNames.length);
  return results;
}

export async function listRDSInstances(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // MaxRecords tops out at 100; the next page's `Marker` sits in the Result.
  const instances = await collectPages(async (marker) => {
    const data = await ctx.ec2Query<Record<string, unknown>>(
      "rds",
      "DescribeDBInstances",
      "2014-10-31",
      { MaxRecords: "100", ...tokenParam("Marker", marker) },
    );
    const result = data["DescribeDBInstancesResult"] as Record<string, unknown> | undefined;
    return {
      items: ensureArray(
        (result?.["DBInstances"] as Record<string, unknown> | undefined)?.["DBInstance"],
      ) as Record<string, unknown>[],
      next: result?.["Marker"],
    };
  });
  return instances.map((db) => {
    const dbId = String(db["DBInstanceIdentifier"] ?? "");
    const endpoint = db["Endpoint"] as Record<string, unknown> | undefined;
    const engine = String(db["Engine"] ?? "");
    const host = String(endpoint?.["Address"] ?? "");
    const port = String(endpoint?.["Port"] ?? "");
    const masterUsername = String(db["MasterUsername"] ?? "");
    // The instance's network placement rides along on the DB subnet group
    // (there is no separate subnet-group resource type, so the VPC and subnet
    // ids it carries are lifted onto the instance itself).
    const subnetGroup = db["DBSubnetGroup"] as Record<string, unknown> | undefined;
    const subnets = ensureArray(
      (subnetGroup?.["Subnets"] as Record<string, unknown> | undefined)?.["Subnet"],
    ) as Record<string, unknown>[];
    return {
      id: ctx.id(accountId, "rds-instance", dbId),
      pluginId: "aws",
      resourceTypeId: "rds-instance",
      accountId,
      displayName: dbId,
      fields: {
        dbInstanceId: dbId,
        region: ctx.region,
        engine,
        engineVersion: String(db["EngineVersion"] ?? ""),
        instanceClass: String(db["DBInstanceClass"] ?? ""),
        // What RDS Extended Support bills on; 0 (unknown) for db.serverless.
        vcpus: rdsInstanceClassVcpus(String(db["DBInstanceClass"] ?? "")) ?? 0,
        engineLifecycleSupport: String(db["EngineLifecycleSupport"] ?? ""),
        status: String(db["DBInstanceStatus"] ?? ""),
        allocatedStorage: Number(db["AllocatedStorage"] ?? 0),
        ...rdsStorageLimit(engine, db),
        availabilityZone: String(db["AvailabilityZone"] ?? ""),
        multiAZ: String(db["MultiAZ"]) === "true",
        vpcId: String(subnetGroup?.["VpcId"] ?? ""),
        subnetIds: joinIds(subnets.map((s) => s["SubnetIdentifier"])),
        securityGroupIds: rdsSecurityGroupIds(db),
        dbClusterIdentifier: String(db["DBClusterIdentifier"] ?? ""),
        // Read by the idle rule: a database younger than the lookback window
        // has not had the chance to be used yet.
        createdTime: String(db["InstanceCreateTime"] ?? ""),
      },
      resolvedOutputs: {
        endpoint: host,
        port,
        masterUsername,
        connectionString: host ? buildRdsConnectionString(engine, masterUsername, host, port) : "",
      },
      secretStates: [],
      externalId: dbId,
      createdAt: String(db["InstanceCreateTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

/**
 * The size an instance's storage can reach before it is full: the storage
 * autoscaling ceiling (`MaxAllocatedStorage`, GiB) when autoscaling is on,
 * else the allocated size (`AllocatedStorage`, GiB), both from
 * DescribeDBInstances
 * (https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DBInstance.html,
 * read 2026-11-23). Aurora instances keep their data on the cluster volume
 * and report a placeholder size, so they get no limit.
 */
export function rdsStorageLimit(
  engine: string,
  db: Record<string, unknown>,
): { storageLimitGb?: number } {
  if (engine.startsWith("aurora")) return {};
  const max = Number(db["MaxAllocatedStorage"] ?? 0);
  const allocated = Number(db["AllocatedStorage"] ?? 0);
  const limit = Math.max(
    Number.isFinite(max) ? max : 0,
    Number.isFinite(allocated) ? allocated : 0,
  );
  return limit > 0 ? { storageLimitGb: limit } : {};
}

function buildRdsConnectionString(
  engine: string,
  username: string,
  host: string,
  port: string,
): string {
  const userPart = username ? `${username}@` : "";
  const portPart = port ? `:${port}` : "";
  if (engine.startsWith("postgres") || engine === "aurora-postgresql") {
    return `postgresql://${userPart}${host}${portPart}`;
  }
  if (engine === "mysql" || engine === "mariadb" || engine === "aurora-mysql") {
    return `mysql://${userPart}${host}${portPart}`;
  }
  if (engine.startsWith("sqlserver")) {
    return `sqlserver://${userPart}${host}${portPart}`;
  }
  return `${host}${portPart}`;
}

export async function listS3Buckets(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // S3 ListBuckets uses XML REST GET to the S3 endpoint. An unpaginated call
  // is rejected for accounts above the default bucket quota, so always page:
  // `ContinuationToken` sits directly under `<ListAllMyBucketsResult>`.
  const bucketList = await collectPages(async (continuationToken) => {
    const data = await ctx.xmlGet<Record<string, unknown>>(
      "s3",
      `/${queryString({ "max-buckets": 10000, "continuation-token": continuationToken })}`,
    );
    const bucketsContainer = data["Buckets"] as Record<string, unknown> | undefined;
    return {
      items: ensureArray(bucketsContainer?.["Bucket"]) as Record<string, unknown>[],
      next: data["ContinuationToken"],
    };
  });
  return bucketList.map((b) => {
    const name = String(b["Name"] ?? "");
    return {
      id: ctx.id(accountId, "s3-bucket", name),
      pluginId: "aws",
      resourceTypeId: "s3-bucket",
      accountId,
      displayName: name,
      fields: {
        name,
        region: ctx.region,
        creationDate: String(b["CreationDate"] ?? ""),
      },
      resolvedOutputs: {
        bucketArn: `arn:aws:s3:::${name}`,
        endpoint: `https://${name}.s3.${ctx.region}.amazonaws.com`,
      },
      secretStates: [],
      externalId: name,
      createdAt: String(b["CreationDate"] ?? "") || ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

export async function listLambdaFunctions(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // ListFunctions returns at most 50 a page; follow NextMarker so accounts with
  // more functions than one page still list all of them.
  const functions = await collectPages(
    async (marker) => {
      const path = marker
        ? `/2015-03-31/functions?MaxItems=50&Marker=${encodeURIComponent(marker)}`
        : "/2015-03-31/functions?MaxItems=50";
      const data = await ctx.jsonGet<{
        Functions?: Record<string, unknown>[];
        NextMarker?: string | null;
      }>("lambda", path);
      return { items: data.Functions ?? [], next: data.NextMarker };
    },
    { path: `/2015-03-31/functions in ${ctx.region}` },
  );
  return functions.map((fn) => {
    const name = String(fn["FunctionName"] ?? "");
    // ListFunctions returns the full FunctionConfiguration, VPC attachment
    // included: no per-function GetFunctionConfiguration needed.
    const vpcConfig = fn["VpcConfig"] as Record<string, unknown> | undefined;
    const logging = fn["LoggingConfig"] as Record<string, unknown> | undefined;
    const snapStart = fn["SnapStart"] as Record<string, unknown> | undefined;
    const ephemeral = fn["EphemeralStorage"] as Record<string, unknown> | undefined;
    const capacityProvider = (
      fn["CapacityProviderConfig"] as Record<string, unknown> | undefined
    )?.["LambdaManagedInstancesCapacityProviderConfig"] as Record<string, unknown> | undefined;
    const architectures = Array.isArray(fn["Architectures"])
      ? (fn["Architectures"] as string[])
      : [];
    return {
      id: ctx.id(accountId, "lambda-function", name),
      pluginId: "aws",
      resourceTypeId: "lambda-function",
      accountId,
      displayName: name,
      fields: {
        name,
        region: ctx.region,
        runtime: String(fn["Runtime"] ?? ""),
        handler: String(fn["Handler"] ?? ""),
        // Lambda omits Architectures on functions created before arm64
        // existed; those all run on x86_64, the documented default.
        architecture: architectures[0] ?? "x86_64",
        packageType: String(fn["PackageType"] ?? "Zip"),
        codeSize: Number(fn["CodeSize"] ?? 0),
        memorySize: Number(fn["MemorySize"] ?? 0),
        timeout: Number(fn["Timeout"] ?? 0),
        ephemeralStorageMb: Number(ephemeral?.["Size"] ?? 512),
        logFormat: String(logging?.["LogFormat"] ?? "Text"),
        applicationLogLevel: String(logging?.["ApplicationLogLevel"] ?? ""),
        systemLogLevel: String(logging?.["SystemLogLevel"] ?? ""),
        logGroup: String(logging?.["LogGroup"] ?? `/aws/lambda/${name}`),
        snapStart: String(snapStart?.["ApplyOn"] ?? "None"),
        capacityProviderArn: String(capacityProvider?.["CapacityProviderArn"] ?? ""),
        durableExecution: Boolean(fn["DurableConfig"]),
        state: String(fn["State"] ?? fn["LastUpdateStatus"] ?? "Active"),
        lastModified: String(fn["LastModified"] ?? ""),
        roleArn: String(fn["Role"] ?? ""),
        vpcId: String(vpcConfig?.["VpcId"] ?? ""),
        subnetIds: joinIds((vpcConfig?.["SubnetIds"] as string[] | undefined) ?? []),
        securityGroupIds: joinIds((vpcConfig?.["SecurityGroupIds"] as string[] | undefined) ?? []),
      },
      resolvedOutputs: {
        functionArn: String(fn["FunctionArn"] ?? ""),
      },
      secretStates: [],
      externalId: name,
      createdAt: String(fn["LastModified"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listECSServices(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // First list clusters, then list services in each cluster
  const clusterArns = await collectPages(async (nextToken) => {
    const page = await ctx.json<{ clusterArns?: string[]; nextToken?: string | null }>(
      "ecs",
      "AmazonEC2ContainerServiceV20141113.ListClusters",
      { maxResults: 100, ...tokenParam("nextToken", nextToken) },
    );
    return { items: page.clusterArns ?? [], next: page.nextToken };
  });
  const results: ResourceInstance[] = [];
  const unreadable = new UnreadableRows();

  for (const clusterArn of clusterArns) {
    const clusterName = clusterArn.split("/").pop() ?? clusterArn;
    try {
      // ListServices returns only 10 a page unless asked for more (max 100).
      const serviceArns = await collectPages(async (nextToken) => {
        const page = await ctx.json<{ serviceArns?: string[]; nextToken?: string | null }>(
          "ecs",
          "AmazonEC2ContainerServiceV20141113.ListServices",
          { cluster: clusterArn, maxResults: 100, ...tokenParam("nextToken", nextToken) },
        );
        return { items: page.serviceArns ?? [], next: page.nextToken };
      });
      if (serviceArns.length === 0) continue;

      // DescribeServices accepts at most 10 services per call.
      const services: Record<string, unknown>[] = [];
      for (let i = 0; i < serviceArns.length; i += 10) {
        const servicesData = await ctx.json<{ services?: Record<string, unknown>[] }>(
          "ecs",
          "AmazonEC2ContainerServiceV20141113.DescribeServices",
          { cluster: clusterArn, services: serviceArns.slice(i, i + 10) },
        );
        services.push(...(servicesData.services ?? []));
      }

      for (const svc of services) {
        const serviceName = String(svc["serviceName"] ?? "");
        const serviceArn = String(svc["serviceArn"] ?? "");
        results.push({
          id: ctx.id(accountId, "ecs-service", `${clusterName}/${serviceName}`),
          pluginId: "aws",
          resourceTypeId: "ecs-service",
          accountId,
          displayName: serviceName,
          fields: {
            serviceName,
            clusterName,
            region: ctx.region,
            status: String(svc["status"] ?? ""),
            launchType: String(svc["launchType"] ?? ""),
            desiredCount: Number(svc["desiredCount"] ?? 0),
            runningCount: Number(svc["runningCount"] ?? 0),
            taskDefinition:
              String(svc["taskDefinition"] ?? "")
                .split("/")
                .pop() ?? "",
          },
          resolvedOutputs: { serviceArn },
          secretStates: [],
          externalId: `${clusterName}/${serviceName}`,
          createdAt: String(svc["createdAt"] ?? ctx.now()),
          updatedAt: ctx.now(),
        });
      }
    } catch (err) {
      unreadable.note(err);
      // Skip clusters we can't access
    }
  }
  unreadable.reportIfEveryRowRefused(clusterArns.length);
  return results;
}

export async function listDynamoDBTables(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // ListTables pages by table name: the last name of one page is where the
  // next one starts.
  const tableNames = await collectPages(async (startName) => {
    const page = await ctx.json<{ TableNames?: string[]; LastEvaluatedTableName?: string }>(
      "dynamodb",
      "DynamoDB_20120810.ListTables",
      { Limit: 100, ...tokenParam("ExclusiveStartTableName", startName) },
    );
    return { items: page.TableNames ?? [], next: page.LastEvaluatedTableName };
  });
  const results: ResourceInstance[] = [];
  const unreadable = new UnreadableRows();

  for (const tableName of tableNames) {
    try {
      const detail = await ctx.json<{ Table: Record<string, unknown> }>(
        "dynamodb",
        "DynamoDB_20120810.DescribeTable",
        { TableName: tableName },
      );
      const t = detail.Table;
      const keySchema = t["KeySchema"] as Array<Record<string, string>> | undefined;
      const partitionKey = keySchema?.find((k) => k["KeyType"] === "HASH")?.["AttributeName"] ?? "";
      const sortKey = keySchema?.find((k) => k["KeyType"] === "RANGE")?.["AttributeName"] ?? "";
      const billingMode = String(
        (t["BillingModeSummary"] as Record<string, unknown> | undefined)?.["BillingMode"] ??
          "PROVISIONED",
      );
      // Table-level provisioned capacity (an on-demand table reports 0s), for
      // the idle rule's utilisation and the on-demand comparison.
      const throughput = t["ProvisionedThroughput"] as Record<string, unknown> | undefined;
      // Stash schema + indexes as JSON so the detail renderer can show a
      // "Schema & indexes" tab without re-calling DescribeTable. The leading
      // underscore marks the field as internal: render-resource.ts strips
      // it before populating the Details key-value list.
      const indexesPayload = {
        attributeDefinitions: (t["AttributeDefinitions"] as unknown[]) ?? [],
        keySchema: (t["KeySchema"] as unknown[]) ?? [],
        globalSecondaryIndexes: (t["GlobalSecondaryIndexes"] as unknown[]) ?? [],
        localSecondaryIndexes: (t["LocalSecondaryIndexes"] as unknown[]) ?? [],
      };

      results.push({
        id: ctx.id(accountId, "dynamodb-table", tableName),
        pluginId: "aws",
        resourceTypeId: "dynamodb-table",
        accountId,
        displayName: tableName,
        fields: {
          tableName,
          region: ctx.region,
          status: String(t["TableStatus"] ?? ""),
          itemCount: Number(t["ItemCount"] ?? 0),
          sizeBytes: Number(t["TableSizeBytes"] ?? 0),
          billingMode,
          provisionedReadCapacityUnits: Number(throughput?.["ReadCapacityUnits"] ?? 0),
          provisionedWriteCapacityUnits: Number(throughput?.["WriteCapacityUnits"] ?? 0),
          createdTime: String(t["CreationDateTime"] ?? ""),
          partitionKey,
          ...(sortKey ? { sortKey } : {}),
          _indexesJson: JSON.stringify(indexesPayload),
        },
        resolvedOutputs: {
          tableArn: String(t["TableArn"] ?? ""),
        },
        secretStates: [],
        externalId: tableName,
        createdAt: String(t["CreationDateTime"] ?? ctx.now()),
        updatedAt: ctx.now(),
      });
    } catch (err) {
      unreadable.note(err);
      // Skip tables we can't describe
    }
  }
  unreadable.reportIfEveryRowRefused(tableNames.length);
  return results;
}

export async function listElastiCacheClusters(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const clusters = await collectPages(async (marker) => {
    const data = await ctx.ec2Query<Record<string, unknown>>(
      "elasticache",
      "DescribeCacheClusters",
      "2015-02-02",
      { ShowCacheNodeInfo: "true", MaxRecords: "100", ...tokenParam("Marker", marker) },
    );
    const result = data["DescribeCacheClustersResult"] as Record<string, unknown> | undefined;
    return {
      items: ensureArray(
        (result?.["CacheClusters"] as Record<string, unknown> | undefined)?.["CacheCluster"],
      ) as Record<string, unknown>[],
      next: result?.["Marker"],
    };
  });
  return clusters.map((c) => {
    const clusterId = String(c["CacheClusterId"] ?? "");
    const nodesContainer = c["CacheNodes"] as Record<string, unknown> | undefined;
    const nodes = ensureArray(nodesContainer?.["CacheNode"]) as Record<string, unknown>[];
    const endpoint = nodes[0]?.["Endpoint"] as Record<string, unknown> | undefined;
    // VPC clusters report their groups under `SecurityGroups` (the legacy
    // EC2-Classic `CacheSecurityGroups` list holds names, not sg- ids).
    const securityGroups = ensureArray(
      (c["SecurityGroups"] as Record<string, unknown> | undefined)?.["member"],
    ) as Record<string, unknown>[];

    return {
      id: ctx.id(accountId, "elasticache-cluster", clusterId),
      pluginId: "aws",
      resourceTypeId: "elasticache-cluster",
      accountId,
      displayName: clusterId,
      fields: {
        clusterId,
        region: ctx.region,
        engine: String(c["Engine"] ?? ""),
        engineVersion: String(c["EngineVersion"] ?? ""),
        nodeType: String(c["CacheNodeType"] ?? ""),
        numNodes: Number(c["NumCacheNodes"] ?? 0),
        status: String(c["CacheClusterStatus"] ?? ""),
        availabilityZone: String(c["PreferredAvailabilityZone"] ?? ""),
        securityGroupIds: joinIds(securityGroups.map((g) => g["SecurityGroupId"])),
        // A member of a replication group is removed with the group, not alone.
        replicationGroupId: String(c["ReplicationGroupId"] ?? ""),
        createdTime: String(c["CacheClusterCreateTime"] ?? ""),
      },
      resolvedOutputs: {
        endpoint: String(endpoint?.["Address"] ?? ""),
        port: String(endpoint?.["Port"] ?? ""),
        // Valkey is wire-compatible with Redis and clients only know the
        // redis:// scheme, so it gets that rather than its engine name.
        connectionString: endpoint?.["Address"]
          ? `${c["Engine"] === "valkey" ? "redis" : String(c["Engine"] ?? "redis")}://${String(endpoint["Address"])}:${String(endpoint["Port"] ?? 6379)}`
          : "",
      },
      secretStates: [],
      externalId: clusterId,
      createdAt: String(c["CacheClusterCreateTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listSQSQueues(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // Without MaxResults, ListQueues stops at 1,000 queues and never returns a
  // NextToken, so the rest are dropped silently.
  const queueUrls = await collectPages(async (nextToken) => {
    const page = await ctx.json<{ QueueUrls?: string[]; NextToken?: string | null }>(
      "sqs",
      "AmazonSQS.ListQueues",
      { MaxResults: 1000, ...tokenParam("NextToken", nextToken) },
    );
    return { items: page.QueueUrls ?? [], next: page.NextToken };
  });
  const results: ResourceInstance[] = [];
  const unreadable = new UnreadableRows();

  for (const queueUrl of queueUrls) {
    try {
      const attrs = await ctx.json<{ Attributes?: Record<string, string> }>(
        "sqs",
        "AmazonSQS.GetQueueAttributes",
        {
          QueueUrl: queueUrl,
          AttributeNames: ["All"],
        },
      );
      const a = attrs.Attributes ?? {};
      const queueName = queueUrl.split("/").pop() ?? queueUrl;

      results.push({
        id: ctx.id(accountId, "sqs-queue", queueName),
        pluginId: "aws",
        resourceTypeId: "sqs-queue",
        accountId,
        displayName: queueName,
        fields: {
          queueName,
          queueUrl,
          region: ctx.region,
          approximateMessages: Number(a["ApproximateNumberOfMessages"] ?? 0),
          approximateMessagesDelayed: Number(a["ApproximateNumberOfMessagesDelayed"] ?? 0),
          approximateMessagesNotVisible: Number(a["ApproximateNumberOfMessagesNotVisible"] ?? 0),
          isFifo: queueName.endsWith(".fifo"),
        },
        resolvedOutputs: {
          queueArn: a["QueueArn"] ?? "",
        },
        secretStates: [],
        externalId: queueName,
        createdAt: String(
          a["CreatedTimestamp"]
            ? new Date(Number(a["CreatedTimestamp"]) * 1000).toISOString()
            : ctx.now(),
        ),
        updatedAt: ctx.now(),
      });
    } catch (err) {
      unreadable.note(err);
      // Skip queues we can't describe
    }
  }
  unreadable.reportIfEveryRowRefused(queueUrls.length);
  return results;
}

export async function listSNSTopics(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // ListTopics has no page-size parameter (AWS returns up to 100 a page).
  const topicEntries = await collectPages(async (nextToken) => {
    const data = await ctx.ec2Query<Record<string, unknown>>(
      "sns",
      "ListTopics",
      "2010-03-31",
      tokenParam("NextToken", nextToken),
    );
    const listResult = data["ListTopicsResult"] as Record<string, unknown> | undefined;
    const topicsContainer = listResult?.["Topics"] as Record<string, unknown> | undefined;
    return {
      items: ensureArray(topicsContainer?.["member"]) as Record<string, unknown>[],
      next: listResult?.["NextToken"],
    };
  });
  const results: ResourceInstance[] = [];

  for (const topic of topicEntries) {
    const topicArn = String(topic["TopicArn"] ?? "");
    const topicName = topicArn.split(":").pop() ?? topicArn;
    try {
      const attrData = await ctx.ec2Query<Record<string, unknown>>(
        "sns",
        "GetTopicAttributes",
        "2010-03-31",
        { TopicArn: topicArn },
      );
      const attrResult = attrData["GetTopicAttributesResult"] as
        Record<string, unknown> | undefined;
      const attrEntries = ensureArray(
        (attrResult?.["Attributes"] as Record<string, unknown> | undefined)?.["entry"],
      ) as Record<string, unknown>[];
      const a: Record<string, string> = {};
      for (const entry of attrEntries) {
        const key = String(entry["key"] ?? "");
        const value = String(entry["value"] ?? "");
        if (key) a[key] = value;
      }
      results.push({
        id: ctx.id(accountId, "sns-topic", topicName),
        pluginId: "aws",
        resourceTypeId: "sns-topic",
        accountId,
        displayName: topicName,
        fields: {
          topicName,
          topicArn,
          region: ctx.region,
          subscriptionCount: Number(a["SubscriptionsConfirmed"] ?? 0),
          isFifo: topicName.endsWith(".fifo"),
        },
        resolvedOutputs: { topicArn },
        secretStates: [],
        externalId: topicName,
        createdAt: ctx.now(),
        updatedAt: ctx.now(),
      });
    } catch (err) {
      // Refused: keep the row with what the list gave. Anything else throws,
      // or a throttle would overwrite its stored counts with these blanks.
      rethrowUnlessRowUnreadable(err);
      results.push({
        id: ctx.id(accountId, "sns-topic", topicName),
        pluginId: "aws",
        resourceTypeId: "sns-topic",
        accountId,
        displayName: topicName,
        fields: {
          topicName,
          topicArn,
          region: ctx.region,
          subscriptionCount: 0,
          isFifo: topicName.endsWith(".fifo"),
        },
        resolvedOutputs: { topicArn },
        secretStates: [],
        externalId: topicName,
        createdAt: ctx.now(),
        updatedAt: ctx.now(),
      });
    }
  }
  return results;
}

export async function listECRRepositories(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const repos = await collectPages(async (nextToken) => {
    const page = await ctx.json<{
      repositories?: Record<string, unknown>[];
      nextToken?: string | null;
    }>("ecr", "AmazonEC2ContainerRegistry_V20150921.DescribeRepositories", {
      maxResults: 1000,
      ...tokenParam("nextToken", nextToken),
    });
    return { items: page.repositories ?? [], next: page.nextToken };
  });
  return repos.map((repo) => {
    const name = String(repo["repositoryName"] ?? "");
    const repositoryUri = String(repo["repositoryUri"] ?? "");
    return {
      id: ctx.id(accountId, "ecr-repository", name),
      pluginId: "aws",
      resourceTypeId: "ecr-repository",
      accountId,
      displayName: name,
      fields: {
        repositoryName: name,
        region: ctx.region,
        registryId: String(repo["registryId"] ?? ""),
        imageCount: 0, // Would need a separate DescribeImages call
        imageScanOnPush:
          (repo["imageScanningConfiguration"] as Record<string, unknown> | undefined)?.[
            "scanOnPush"
          ] === true,
        encryptionType: String(
          (repo["encryptionConfiguration"] as Record<string, unknown> | undefined)?.[
            "encryptionType"
          ] ?? "AES256",
        ),
      },
      resolvedOutputs: {
        repositoryUri,
        repositoryArn: String(repo["repositoryArn"] ?? ""),
        // Registry host for docker login: the repositoryUri minus the
        // per-repo path. The docker credentials themselves (username /
        // password / dockerConfigJson) are minted on demand in resolveOutput.
        serverUrl: repositoryUri.split("/")[0] ?? "",
      },
      secretStates: [],
      externalId: name,
      createdAt: String(repo["createdAt"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listSecretsManagerSecrets(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // A page can come back empty and still carry a NextToken, so the walk
  // follows the token rather than stopping on an empty list.
  const secrets = await collectPages(async (nextToken) => {
    const page = await ctx.json<{ SecretList?: Record<string, unknown>[]; NextToken?: string }>(
      "secretsmanager",
      "secretsmanager.ListSecrets",
      { MaxResults: 100, ...tokenParam("NextToken", nextToken) },
    );
    return { items: page.SecretList ?? [], next: page.NextToken };
  });
  return secrets.map((s) => {
    const name = String(s["Name"] ?? "");
    return {
      id: ctx.id(accountId, "secrets-manager-secret", name),
      pluginId: "aws",
      resourceTypeId: "secrets-manager-secret",
      accountId,
      displayName: name,
      fields: {
        name,
        region: ctx.region,
        description: String(s["Description"] ?? ""),
        lastAccessedDate: String(s["LastAccessedDate"] ?? ""),
        lastChangedDate: String(s["LastChangedDate"] ?? ""),
        // Empty when AWS has never recorded a rotation: expiry evaluation
        // falls back to createdDate via the type's fallbackFieldKey.
        lastRotatedDate: String(s["LastRotatedDate"] ?? ""),
        createdDate: String(s["CreatedDate"] ?? ""),
        rotationEnabled: s["RotationEnabled"] === true,
      },
      resolvedOutputs: {
        secretArn: String(s["ARN"] ?? ""),
      },
      secretStates: [],
      externalId: name,
      createdAt: String(s["CreatedDate"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listCloudFrontDistributions(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // CloudFront is a REST-XML API: `ListDistributions` answers with a
  // `<DistributionList>` document, never JSON, so this has to go through the
  // XML transport. `parseXml` strips the single root element, which means what
  // lands here is the *body* of `<DistributionList>`: an `<Items>` container
  // holding one `<DistributionSummary>` per distribution (absent entirely when
  // the account has none).
  //
  // It pages with `Marker`/`MaxItems`: `IsTruncated` and `NextMarker` are
  // direct children of `<DistributionList>`.
  const items = await collectPages(async (marker) => {
    const data = await ctx.xmlGet<{
      Items?: { DistributionSummary?: Record<string, unknown> | Record<string, unknown>[] };
      IsTruncated?: string;
      NextMarker?: string;
    }>("cloudfront", `/2020-05-31/distribution${queryString({ MaxItems: 100, Marker: marker })}`);
    return {
      items: ensureArray(data.Items?.DistributionSummary),
      next: data.IsTruncated === "true" ? data.NextMarker : undefined,
    };
  });
  return items.map((dist) => {
    const distId = String(dist["Id"] ?? "");
    // Origins ship with the distribution summary as
    // `<Origins><Items><Origin>…</Origin></Items></Origins>`; `ensureArray`
    // covers the single-origin case, which parses to a bare object.
    const originsContainer = dist["Origins"] as Record<string, unknown> | undefined;
    const origins = ensureArray(
      (originsContainer?.["Items"] as Record<string, unknown> | undefined)?.["Origin"],
    ) as Record<string, unknown>[];
    const originDomains = origins.map((origin) => String(origin["DomainName"] ?? ""));
    // An S3 origin's domain is `<bucket>.s3[.-]<region>.amazonaws.com`; the
    // bucket resource is keyed by the bare name, so peel it off.
    const originBucketNames = originDomains.map((domain) => {
      if (!domain.endsWith(".amazonaws.com")) return "";
      const marker = domain.indexOf(".s3");
      return marker > 0 ? domain.slice(0, marker) : "";
    });
    // `<Aliases><Items><CNAME>…</CNAME></Items></Aliases>` and
    // `<ViewerCertificate><MinimumProtocolVersion>` are both on the summary.
    const aliases = ensureArray(
      (
        (dist["Aliases"] as Record<string, unknown> | undefined)?.["Items"] as
          Record<string, unknown> | undefined
      )?.["CNAME"],
    ).map((cname) => String(cname ?? ""));
    const minimumProtocolVersion = String(
      (dist["ViewerCertificate"] as Record<string, unknown> | undefined)?.[
        "MinimumProtocolVersion"
      ] ?? "",
    );
    return {
      id: ctx.id(accountId, "cloudfront-distribution", distId),
      pluginId: "aws",
      resourceTypeId: "cloudfront-distribution",
      accountId,
      displayName: String(dist["Comment"] ?? "") || distId,
      fields: {
        distributionId: distId,
        domainName: String(dist["DomainName"] ?? ""),
        status: String(dist["Status"] ?? ""),
        enabled: dist["Enabled"] === true || dist["Enabled"] === "true",
        comment: String(dist["Comment"] ?? ""),
        priceClass: String(dist["PriceClass"] ?? ""),
        httpVersion: String(dist["HttpVersion"] ?? ""),
        originDomains: joinIds(originDomains),
        originBucketNames: joinIds(originBucketNames),
        aliases: joinIds(aliases),
        minimumProtocolVersion,
      },
      resolvedOutputs: {
        distributionArn: String(dist["ARN"] ?? ""),
      },
      secretStates: [],
      externalId: distId,
      createdAt: String(dist["LastModifiedTime"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}

export async function listIAMUsers(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  // IAM pages with Marker/MaxItems; `Marker` is only meaningful while
  // `IsTruncated` is true.
  const users = await collectPages(async (marker) => {
    const data = await ctx.ec2Query<Record<string, unknown>>("iam", "ListUsers", "2010-05-08", {
      MaxItems: "1000",
      ...tokenParam("Marker", marker),
    });
    const listResult = data["ListUsersResult"] as Record<string, unknown> | undefined;
    return {
      items: ensureArray(
        (listResult?.["Users"] as Record<string, unknown> | undefined)?.["member"],
      ) as Record<string, unknown>[],
      next: listResult?.["IsTruncated"] === "true" ? listResult["Marker"] : undefined,
    };
  });
  return users.map((u) => {
    const userName = String(u["UserName"] ?? "");
    return {
      id: ctx.id(accountId, "iam-user", userName),
      pluginId: "aws",
      resourceTypeId: "iam-user",
      accountId,
      displayName: userName,
      fields: {
        userName,
        userId: String(u["UserId"] ?? ""),
        path: String(u["Path"] ?? "/"),
        createDate: String(u["CreateDate"] ?? ""),
        passwordLastUsed: String(u["PasswordLastUsed"] ?? ""),
      },
      resolvedOutputs: {
        userArn: String(u["Arn"] ?? ""),
      },
      secretStates: [],
      externalId: userName,
      createdAt: String(u["CreateDate"] ?? ctx.now()),
      updatedAt: ctx.now(),
    };
  });
}
