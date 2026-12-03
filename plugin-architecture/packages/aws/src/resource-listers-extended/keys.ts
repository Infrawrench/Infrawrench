/**
 * Listers for the keys, certificates and TLS or SSH policies the quantum
 * readiness inventory reads: KMS keys, EC2 key pairs, IAM server certificates,
 * Transfer Family servers and API Gateway custom domain names.
 *
 * None of them stores key material. A KMS key is described by its metadata, a
 * key pair by its type, and a server certificate by the algorithm of its
 * public key, read out of the certificate and then dropped.
 */

import { certificateKeyAlgorithm, type ResourceInstance } from "@infrawrench/plugin-base";
import { ensureArray } from "../xml.js";
import type { ListerContext } from "../resource-listers.js";
import { collectPages, queryString, tokenParam } from "../paginate.js";
import { rethrowUnlessRowUnreadable, UnreadableRows } from "../aws-errors.js";

type Row = Record<string, unknown>;

/** JSON 1.1 timestamps are epoch seconds; REST ones are already ISO strings. */
function isoDate(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value * 1000).toISOString();
  }
  return typeof value === "string" ? value : "";
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

/**
 * Customer managed KMS keys.
 *
 * https://docs.aws.amazon.com/kms/latest/APIReference/API_ListKeys.html
 * https://docs.aws.amazon.com/kms/latest/APIReference/API_DescribeKey.html
 * https://docs.aws.amazon.com/kms/latest/APIReference/API_ListAliases.html
 * https://docs.aws.amazon.com/kms/latest/APIReference/API_GetKeyRotationStatus.html
 *
 * `ListKeys` gives ids only, so each key costs a `DescribeKey`. AWS managed
 * keys (`alias/aws/...`) are left out: they are always symmetric, AWS rotates
 * them, and nobody can change or delete them. Their aliases name them, which
 * saves describing them at all; `KeyManager` catches any that have no alias.
 * Rotation is asked only where it can be on: symmetric encryption keys.
 */
export async function listKMSKeys(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const keys = await collectPages(async (marker) => {
    const data = await ctx.json<{ Keys?: Row[]; NextMarker?: string; Truncated?: boolean }>(
      "kms",
      "TrentService.ListKeys",
      { Limit: 1000, ...tokenParam("Marker", marker) },
    );
    return { items: data.Keys ?? [], next: data.Truncated ? data.NextMarker : undefined };
  });
  if (keys.length === 0) return [];

  // An alias is the only name a key has. Without `kms:ListAliases` keys are
  // shown by id, which is still every key.
  const aliasesByKey = new Map<string, string[]>();
  try {
    const aliases = await collectPages(async (marker) => {
      const data = await ctx.json<{ Aliases?: Row[]; NextMarker?: string; Truncated?: boolean }>(
        "kms",
        "TrentService.ListAliases",
        { Limit: 100, ...tokenParam("Marker", marker) },
      );
      return { items: data.Aliases ?? [], next: data.Truncated ? data.NextMarker : undefined };
    });
    for (const alias of aliases) {
      const target = text(alias["TargetKeyId"]);
      const name = text(alias["AliasName"]);
      if (!target || !name) continue;
      aliasesByKey.set(target, [...(aliasesByKey.get(target) ?? []), name]);
    }
  } catch (err) {
    rethrowUnlessRowUnreadable(err);
  }

  const results: ResourceInstance[] = [];
  const unreadable = new UnreadableRows();
  let described = 0;
  for (const key of keys) {
    const keyId = text(key["KeyId"]);
    const aliases = aliasesByKey.get(keyId) ?? [];
    if (aliases.some((a) => a.startsWith("alias/aws/"))) continue;
    described++;
    let meta: Row;
    try {
      const detail = await ctx.json<{ KeyMetadata?: Row }>("kms", "TrentService.DescribeKey", {
        KeyId: keyId,
      });
      meta = detail.KeyMetadata ?? {};
    } catch (err) {
      // A key policy can refuse the describe to a credential that may list.
      // Without its metadata there is no key spec to show, so the row is left out.
      unreadable.note(err);
      continue;
    }
    if (text(meta["KeyManager"]) === "AWS") continue;

    const keySpec = text(meta["KeySpec"]);
    const keyState = text(meta["KeyState"]);
    const rotation: Row = {};
    if (keySpec === "SYMMETRIC_DEFAULT" && !keyState.startsWith("Pending")) {
      try {
        const status = await ctx.json<Row>("kms", "TrentService.GetKeyRotationStatus", {
          KeyId: keyId,
        });
        rotation["rotationEnabled"] = status["KeyRotationEnabled"] === true;
        if (typeof status["RotationPeriodInDays"] === "number") {
          rotation["rotationPeriodInDays"] = status["RotationPeriodInDays"];
        }
        rotation["nextRotationDate"] = isoDate(status["NextRotationDate"]);
      } catch (err) {
        // Keys in a custom key store answer UnsupportedOperationException;
        // rotation is then simply not a property of the key.
        if (!/UnsupportedOperation/.test(err instanceof Error ? err.message : String(err))) {
          rethrowUnlessRowUnreadable(err);
        }
      }
    }

    const alias = aliases.map((a) => a.replace(/^alias\//, "")).join(", ");
    const arn = text(meta["Arn"]) || text(key["KeyArn"]);
    results.push({
      id: ctx.id(accountId, "kms-key", keyId),
      pluginId: "aws",
      resourceTypeId: "kms-key",
      accountId,
      displayName: alias || keyId,
      fields: {
        alias,
        keyId,
        description: text(meta["Description"]),
        keySpec,
        keyUsage: text(meta["KeyUsage"]),
        keyState,
        origin: text(meta["Origin"]),
        multiRegion: meta["MultiRegion"] === true,
        ...rotation,
        deletionDate: isoDate(meta["DeletionDate"]),
        creationDate: isoDate(meta["CreationDate"]),
        region: ctx.region,
      },
      resolvedOutputs: { keyArn: arn },
      secretStates: [],
      externalId: keyId,
      createdAt: isoDate(meta["CreationDate"]) || ctx.now(),
      updatedAt: ctx.now(),
    });
  }
  unreadable.reportIfEveryRowRefused(described);
  return results;
}

/**
 * EC2 key pairs. `DescribeKeyPairs` returns every key pair in one answer and
 * takes no page size. The public key is not asked for.
 * https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeKeyPairs.html
 */
export async function listEC2KeyPairs(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const data = await ctx.ec2<Row>("DescribeKeyPairs");
  const pairs = ensureArray((data["keySet"] as Row | undefined)?.["item"]) as Row[];
  return pairs.map((pair) => {
    const keyName = text(pair["keyName"]);
    const keyPairId = text(pair["keyPairId"]);
    return {
      id: ctx.id(accountId, "ec2-key-pair", keyPairId || keyName),
      pluginId: "aws",
      resourceTypeId: "ec2-key-pair",
      accountId,
      displayName: keyName || keyPairId,
      fields: {
        keyName,
        keyPairId,
        keyType: text(pair["keyType"]),
        keyFingerprint: text(pair["keyFingerprint"]),
        createTime: text(pair["createTime"]),
        region: ctx.region,
      },
      resolvedOutputs: { keyName },
      secretStates: [],
      externalId: keyPairId || keyName,
      createdAt: text(pair["createTime"]) || ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

/**
 * IAM server certificates. The list has names and dates only, so the key
 * algorithm costs one `GetServerCertificate` per certificate. Its PEM body is
 * read for the public key algorithm and not kept.
 * https://docs.aws.amazon.com/IAM/latest/APIReference/API_ListServerCertificates.html
 * https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetServerCertificate.html
 */
export async function listIAMServerCertificates(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const certs = await collectPages(async (marker) => {
    const data = await ctx.ec2Query<Row>("iam", "ListServerCertificates", "2010-05-08", {
      MaxItems: "1000",
      ...tokenParam("Marker", marker),
    });
    const result = data["ListServerCertificatesResult"] as Row | undefined;
    return {
      items: ensureArray(
        (result?.["ServerCertificateMetadataList"] as Row | undefined)?.["member"],
      ) as Row[],
      next: result?.["IsTruncated"] === "true" ? result["Marker"] : undefined,
    };
  });

  const results: ResourceInstance[] = [];
  for (const cert of certs) {
    const name = text(cert["ServerCertificateName"]);
    // Empty when the certificate could not be read: the inventory shows that as unknown.
    let keyAlgorithm = "";
    try {
      const data = await ctx.ec2Query<Row>("iam", "GetServerCertificate", "2010-05-08", {
        ServerCertificateName: name,
      });
      const body = (
        (data["GetServerCertificateResult"] as Row | undefined)?.["ServerCertificate"] as
          Row | undefined
      )?.["CertificateBody"];
      keyAlgorithm = certificateKeyAlgorithm(text(body)) ?? "";
    } catch (err) {
      rethrowUnlessRowUnreadable(err);
    }
    results.push({
      id: ctx.id(accountId, "iam-server-certificate", name),
      pluginId: "aws",
      resourceTypeId: "iam-server-certificate",
      accountId,
      displayName: name,
      fields: {
        name,
        serverCertificateId: text(cert["ServerCertificateId"]),
        path: text(cert["Path"]) || "/",
        keyAlgorithm,
        uploadDate: text(cert["UploadDate"]),
        expiration: text(cert["Expiration"]),
      },
      resolvedOutputs: { certificateArn: text(cert["Arn"]) },
      secretStates: [],
      externalId: name,
      createdAt: text(cert["UploadDate"]) || ctx.now(),
      updatedAt: ctx.now(),
    });
  }
  return results;
}

/**
 * Transfer Family servers. The list lacks the security policy and the
 * protocols, so each server costs a `DescribeServer`, and its host key types a
 * `ListHostKeys` (the server itself only carries a fingerprint).
 * https://docs.aws.amazon.com/transfer/latest/APIReference/API_ListServers.html
 * https://docs.aws.amazon.com/transfer/latest/APIReference/API_DescribedServer.html
 * https://docs.aws.amazon.com/transfer/latest/APIReference/API_ListHostKeys.html
 */
export async function listTransferServers(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const servers = await collectPages(async (nextToken) => {
    const data = await ctx.json<{ Servers?: Row[]; NextToken?: string }>(
      "transfer",
      "TransferService.ListServers",
      { MaxResults: 1000, ...tokenParam("NextToken", nextToken) },
    );
    return { items: data.Servers ?? [], next: data.NextToken };
  });

  const results: ResourceInstance[] = [];
  for (const listed of servers) {
    const serverId = text(listed["ServerId"]);
    let server: Row = listed;
    try {
      const detail = await ctx.json<{ Server?: Row }>(
        "transfer",
        "TransferService.DescribeServer",
        {
          ServerId: serverId,
        },
      );
      server = { ...listed, ...detail.Server };
    } catch (err) {
      // Refused: keep the row with what the list gave, and no policy.
      rethrowUnlessRowUnreadable(err);
    }

    const protocols = (ensureArray(server["Protocols"]) as unknown[]).map(text);
    const sftp = protocols.includes("SFTP");
    let hostKeyTypes = "";
    if (sftp) {
      try {
        const hostKeys = await collectPages(async (nextToken) => {
          const data = await ctx.json<{ HostKeys?: Row[]; NextToken?: string }>(
            "transfer",
            "TransferService.ListHostKeys",
            { ServerId: serverId, MaxResults: 1000, ...tokenParam("NextToken", nextToken) },
          );
          return { items: data.HostKeys ?? [], next: data.NextToken };
        });
        hostKeyTypes = [...new Set(hostKeys.map((k) => text(k["Type"])).filter(Boolean))].join(
          ", ",
        );
      } catch (err) {
        rethrowUnlessRowUnreadable(err);
      }
    }

    const securityPolicy = text(server["SecurityPolicyName"]);
    const endpointType = text(server["EndpointType"]);
    const arn = text(server["Arn"]);
    results.push({
      id: ctx.id(accountId, "transfer-server", serverId),
      pluginId: "aws",
      resourceTypeId: "transfer-server",
      accountId,
      displayName: serverId,
      fields: {
        serverId,
        state: text(server["State"]),
        protocols: protocols.join(", "),
        endpointType,
        securityPolicy,
        sshKexPolicy: sftp ? securityPolicy : "",
        ftpsTlsPolicy: protocols.includes("FTPS") ? securityPolicy : "",
        hostKeyTypes,
        hostKeyFingerprint: text(server["HostKeyFingerprint"]),
        domain: text(server["Domain"]),
        identityProviderType: text(server["IdentityProviderType"]),
        userCount: Number(server["UserCount"] ?? 0),
        certificateArn: text(server["Certificate"]),
        region: ctx.region,
      },
      resolvedOutputs: {
        serverArn: arn,
        // A public server answers at `<server-id>.server.transfer.<region>.amazonaws.com`.
        ...(sftp && endpointType === "PUBLIC"
          ? { endpoint: `${serverId}.server.transfer.${ctx.region}.amazonaws.com` }
          : {}),
      },
      secretStates: [],
      externalId: serverId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    });
  }
  return results;
}

/** The `position` of the next page out of a HAL `_links.next.href`. */
function halNextPosition(data: Row): string | undefined {
  const href = ((data["_links"] as Row | undefined)?.["next"] as Row | undefined)?.["href"];
  if (typeof href !== "string") return undefined;
  return new URLSearchParams(href.split("?")[1] ?? "").get("position") ?? undefined;
}

/**
 * API Gateway custom domain names (the REST API `GET /domainnames`, which
 * also returns the Regional domains HTTP and WebSocket APIs use).
 * https://docs.aws.amazon.com/apigateway/latest/api/API_GetDomainNames.html
 * https://docs.aws.amazon.com/apigateway/latest/api/API_DomainName.html
 *
 * The answer is `{ item, position }` to a client that asks for plain JSON and
 * HAL (`_embedded.item`, `_links.next`) otherwise, where a single item is an
 * object and `types` a bare string; both are read.
 */
export async function listAPIGatewayDomains(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const domains = await collectPages(async (position) => {
    const data = await ctx.jsonGet<Row>(
      "apigateway",
      `/domainnames${queryString({ limit: 500, position })}`,
    );
    const embedded = data["_embedded"] as Row | undefined;
    return {
      items: ensureArray(data["item"] ?? embedded?.["item"]) as Row[],
      next: data["position"] ?? halNextPosition(data),
    };
  });

  return domains.map((domain) => {
    const domainName = text(domain["domainName"]);
    const domainNameId = text(domain["domainNameId"]);
    const config = domain["endpointConfiguration"] as Row | undefined;
    const endpointType = text((ensureArray(config?.["types"]) as unknown[])[0]);
    // A private domain name is unique only with its id.
    const externalId = domainNameId ? `${domainName}+${domainNameId}` : domainName;
    return {
      id: ctx.id(accountId, "api-gateway-domain", externalId),
      pluginId: "aws",
      resourceTypeId: "api-gateway-domain",
      accountId,
      displayName: domainName,
      fields: {
        domainName,
        endpointType,
        securityPolicy: text(domain["securityPolicy"]),
        endpointAccessMode: text(domain["endpointAccessMode"]),
        status: text(domain["domainNameStatus"]),
        certificateArn: text(domain["regionalCertificateArn"] ?? domain["certificateArn"]),
        targetDomainName: text(domain["regionalDomainName"] ?? domain["distributionDomainName"]),
        domainNameId,
        region: ctx.region,
      },
      resolvedOutputs: {
        domainNameArn: text(domain["domainNameArn"]),
        ...(endpointType !== "PRIVATE" && domainName ? { endpoint: domainName } : {}),
      },
      secretStates: [],
      externalId,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}
