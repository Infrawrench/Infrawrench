/**
 * The endpoints an organisation's probes go to, and what each probe saw
 * (`crypto_endpoints`, `crypto_endpoint_probes`).
 *
 * Two kinds of row. A `manual` endpoint is one a person added, and only a
 * person changes or removes it. A `discovered` endpoint is kept in step with
 * synced resources by `discovery.ts`; a person can turn it off, and nothing
 * else about it is theirs to edit, because the next discovery would put it
 * back.
 *
 * Nothing here opens a connection: `probe-now.ts` and `pass.ts` do, through
 * `probe/`. This module is Postgres only, so the list runs on the edge.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import {
  CRYPTO_ENDPOINT_LIMITS,
  cryptoEndpointStatus,
  parseCryptoEndpointValue,
  type CryptoEndpoint,
  type CryptoEndpointCreate,
  type CryptoEndpointListResponse,
  type CryptoEndpointProbe,
  type CryptoEndpointUpdate,
} from "@infrawrench/client-core";
import { db } from "../db/client";
import { cryptoEndpointProbes, cryptoEndpoints, users } from "../db/schema";
import { CryptoInputError } from "./errors";
import { getCryptoSettings } from "./settings";

export type CryptoEndpointRow = typeof cryptoEndpoints.$inferSelect;
export type CryptoEndpointProbeRow = typeof cryptoEndpointProbes.$inferSelect;

/**
 * What a probe returns, as much of it as is stored. Structural, so this
 * module does not import the probe (which opens sockets).
 */
export interface CryptoProbeOutcome {
  checkedAt: Date;
  tlsVersion?: string | null | undefined;
  negotiatedGroup?: string | null | undefined;
  hybridSupported: "yes" | "no" | "unconfirmed" | null;
  pqOnlySupported: boolean | null;
  certificate?:
    | { algorithm: string; keySize?: number | null | undefined; curve?: string | null | undefined }
    | null
    | undefined;
  ssh?:
    | {
        banner?: string | null | undefined;
        kexAlgorithms: readonly string[];
        hostKeyAlgorithms: readonly string[];
      }
    | null
    | undefined;
  errorClass?: string | null | undefined;
}

const TEXT_MAX = 200;
const LIST_MAX = 100;

const capped = (value: string | null | undefined): string | null =>
  typeof value === "string" && value !== "" ? value.slice(0, TEXT_MAX) : null;

const cappedList = (values: readonly string[] | undefined): string[] | null =>
  values ? values.slice(0, LIST_MAX).map((value) => String(value).slice(0, TEXT_MAX)) : null;

/** A stored probe as the API sends it and the inventory reads it. */
export function toWireProbe(row: CryptoEndpointProbeRow): CryptoEndpointProbe {
  const probe: CryptoEndpointProbe = {
    checkedAt: row.checkedAt.toISOString(),
    tlsVersion: row.tlsVersion,
    negotiatedGroup: row.negotiatedGroup,
    hybridSupported: row.hybridSupported,
    pqOnlySupported: row.pqOnlySupported,
    certificate: row.certificateAlgorithm
      ? {
          algorithm: row.certificateAlgorithm,
          keySize: row.certificateKeySize,
          curve: row.certificateCurve,
        }
      : null,
    ssh:
      row.sshKexAlgorithms || row.sshHostKeyAlgorithms || row.sshBanner
        ? {
            banner: row.sshBanner,
            kexAlgorithms: row.sshKexAlgorithms ?? [],
            hostKeyAlgorithms: row.sshHostKeyAlgorithms ?? [],
          }
        : null,
    errorClass: row.errorClass,
  };
  return probe;
}

export function toWireEndpoint(
  row: CryptoEndpointRow,
  probe: CryptoEndpointProbeRow | undefined,
  createdBy: string | null = null,
): CryptoEndpoint {
  const latestProbe = probe ? toWireProbe(probe) : null;
  const target = { host: row.host, port: row.port, protocol: row.protocol };
  return {
    id: row.id,
    ...target,
    origin: row.origin,
    enabled: row.enabled,
    resource:
      row.resourceId && row.resourcePluginId && row.resourceAccountId && row.resourceTypeId
        ? {
            pluginId: row.resourcePluginId,
            accountId: row.resourceAccountId,
            resourceTypeId: row.resourceTypeId,
            resourceId: row.resourceId,
            field: row.resourceField ?? "",
            displayName: row.resourceName ?? row.resourceId,
            count: row.resourceCount,
          }
        : null,
    createdAt: row.createdAt.toISOString(),
    createdBy,
    status: cryptoEndpointStatus(target, latestProbe),
    latestProbe,
  };
}

/** The newest probe of each of the organisation's endpoints. */
export async function latestCryptoProbes(
  organizationId: string,
): Promise<Map<string, CryptoEndpointProbeRow>> {
  const rows = await db
    .select()
    .from(cryptoEndpointProbes)
    .where(eq(cryptoEndpointProbes.organizationId, organizationId))
    .orderBy(desc(cryptoEndpointProbes.checkedAt));
  const latest = new Map<string, CryptoEndpointProbeRow>();
  for (const row of rows) if (!latest.has(row.endpointId)) latest.set(row.endpointId, row);
  return latest;
}

export async function listCryptoEndpointRows(organizationId: string) {
  return db
    .select({
      endpoint: cryptoEndpoints,
      createdByName: users.displayName,
      createdByEmail: users.email,
    })
    .from(cryptoEndpoints)
    .leftJoin(users, eq(users.id, cryptoEndpoints.createdBy))
    .where(eq(cryptoEndpoints.organizationId, organizationId))
    .orderBy(asc(cryptoEndpoints.host), asc(cryptoEndpoints.port), asc(cryptoEndpoints.protocol));
}

/** The organisation's endpoints, each with its latest probe, sorted by host. */
export async function listCryptoEndpoints(
  organizationId: string,
): Promise<CryptoEndpointListResponse> {
  const [rows, probes, settings] = await Promise.all([
    listCryptoEndpointRows(organizationId),
    latestCryptoProbes(organizationId),
    getCryptoSettings(organizationId),
  ]);
  return {
    endpoints: rows.map((row) =>
      toWireEndpoint(
        row.endpoint,
        probes.get(row.endpoint.id),
        row.createdByName || row.createdByEmail || null,
      ),
    ),
    probingEnabled: settings.probingEnabled,
    discoveredOmitted: settings.discoveredOmitted,
    limits: {
      manualPerOrganization: CRYPTO_ENDPOINT_LIMITS.manualPerOrganization,
      discoveredPerOrganization: CRYPTO_ENDPOINT_LIMITS.discoveredPerOrganization,
      probeIntervalHours: CRYPTO_ENDPOINT_LIMITS.probeIntervalHours,
      probeNowCooldownSeconds: CRYPTO_ENDPOINT_LIMITS.probeNowCooldownSeconds,
    },
  };
}

async function endpointRow(organizationId: string, id: string): Promise<CryptoEndpointRow> {
  const [row] = await db
    .select()
    .from(cryptoEndpoints)
    .where(and(eq(cryptoEndpoints.organizationId, organizationId), eq(cryptoEndpoints.id, id)))
    .limit(1);
  if (!row) throw new CryptoInputError("Endpoint not found", 404);
  return row;
}

async function wireEndpoint(organizationId: string, id: string): Promise<CryptoEndpoint> {
  const [row] = await db
    .select({
      endpoint: cryptoEndpoints,
      createdByName: users.displayName,
      createdByEmail: users.email,
    })
    .from(cryptoEndpoints)
    .leftJoin(users, eq(users.id, cryptoEndpoints.createdBy))
    .where(and(eq(cryptoEndpoints.organizationId, organizationId), eq(cryptoEndpoints.id, id)))
    .limit(1);
  if (!row) throw new CryptoInputError("Endpoint not found", 404);
  const [probe] = await db
    .select()
    .from(cryptoEndpointProbes)
    .where(eq(cryptoEndpointProbes.endpointId, id))
    .orderBy(desc(cryptoEndpointProbes.checkedAt))
    .limit(1);
  return toWireEndpoint(row.endpoint, probe, row.createdByName || row.createdByEmail || null);
}

/** One endpoint as the API sends it. 404 when it is not the organisation's. */
export const getCryptoEndpoint = wireEndpoint;

/**
 * Read what a person typed as a target. The host field takes a hostname,
 * `host:port` or a URL. A port or an `ssh://` scheme in the text beats the
 * separate `port` and `protocol`, the rule plugin endpoint values follow. Whether the address may be connected to is the probe's question
 * (the egress guard, on the address actually dialled), not this one's.
 */
export function readCryptoEndpointTarget(input: {
  host: string;
  port?: number | undefined;
  protocol?: "tls" | "ssh" | undefined;
}): { host: string; port: number; protocol: "tls" | "ssh" } {
  if (input.protocol !== undefined && input.protocol !== "tls" && input.protocol !== "ssh") {
    throw new CryptoInputError("protocol must be tls or ssh");
  }
  if (
    input.port !== undefined &&
    (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)
  ) {
    throw new CryptoInputError("port must be between 1 and 65535");
  }
  if (typeof input.host !== "string" || input.host.trim() === "") {
    throw new CryptoInputError("host is required");
  }
  if (/^(?:http|ws):\/\//i.test(input.host.trim())) {
    throw new CryptoInputError("A plain HTTP address has no handshake to probe");
  }
  const parsed = parseCryptoEndpointValue(input.host, {
    port: input.port,
    protocol: input.protocol,
  });
  if (!parsed) throw new CryptoInputError("host must be a hostname, host:port or an https:// URL");
  return parsed;
}

function sameTarget(target: { host: string; port: number; protocol: "tls" | "ssh" }) {
  return and(
    eq(cryptoEndpoints.host, target.host),
    eq(cryptoEndpoints.port, target.port),
    eq(cryptoEndpoints.protocol, target.protocol),
  );
}

/**
 * Add an endpoint by hand. One a discovery already found becomes manual (it
 * now stays whatever the resources do); one already added by hand is a 409.
 */
export async function createCryptoEndpoint(
  organizationId: string,
  input: CryptoEndpointCreate,
  userId: string | null,
): Promise<CryptoEndpoint> {
  const target = readCryptoEndpointTarget(input);
  const [existing] = await db
    .select()
    .from(cryptoEndpoints)
    .where(and(eq(cryptoEndpoints.organizationId, organizationId), sameTarget(target)))
    .limit(1);
  if (existing?.origin === "manual") {
    throw new CryptoInputError("That endpoint is already listed", 409);
  }
  const [{ count } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(cryptoEndpoints)
    .where(
      and(eq(cryptoEndpoints.organizationId, organizationId), eq(cryptoEndpoints.origin, "manual")),
    );
  if (count >= CRYPTO_ENDPOINT_LIMITS.manualPerOrganization) {
    throw new CryptoInputError(
      `An organization can add ${CRYPTO_ENDPOINT_LIMITS.manualPerOrganization} endpoints by hand. Remove one first.`,
      409,
    );
  }
  if (existing) {
    await db
      .update(cryptoEndpoints)
      .set({ origin: "manual", enabled: true, createdBy: userId, updatedAt: new Date() })
      .where(eq(cryptoEndpoints.id, existing.id));
    return wireEndpoint(organizationId, existing.id);
  }
  const id = randomUUID();
  const inserted = await db
    .insert(cryptoEndpoints)
    .values({ id, organizationId, ...target, origin: "manual", createdBy: userId })
    .onConflictDoNothing()
    .returning({ id: cryptoEndpoints.id });
  if (inserted.length === 0) throw new CryptoInputError("That endpoint is already listed", 409);
  return wireEndpoint(organizationId, id);
}

/**
 * Edit an endpoint. A manual one can be pointed elsewhere, which drops what
 * was seen at the old address; a discovered one can only be turned on or off.
 */
export async function updateCryptoEndpoint(
  organizationId: string,
  id: string,
  patch: CryptoEndpointUpdate,
): Promise<CryptoEndpoint> {
  const row = await endpointRow(organizationId, id);
  const retarget =
    patch.host !== undefined || patch.port !== undefined || patch.protocol !== undefined;
  if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
    throw new CryptoInputError("enabled must be a boolean");
  }
  if (!retarget && patch.enabled === undefined) throw new CryptoInputError("Nothing to change");
  if (retarget && row.origin !== "manual") {
    throw new CryptoInputError(
      "This endpoint comes from a synced resource. It can be turned off, not edited.",
    );
  }
  const set: Partial<typeof cryptoEndpoints.$inferInsert> = { updatedAt: new Date() };
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  let moved = false;
  if (retarget) {
    const target = readCryptoEndpointTarget({
      host: patch.host ?? row.host,
      port: patch.port ?? (patch.host === undefined ? row.port : undefined),
      protocol: patch.protocol ?? row.protocol,
    });
    moved =
      target.host !== row.host || target.port !== row.port || target.protocol !== row.protocol;
    if (moved) {
      const [taken] = await db
        .select({ id: cryptoEndpoints.id })
        .from(cryptoEndpoints)
        .where(and(eq(cryptoEndpoints.organizationId, organizationId), sameTarget(target)))
        .limit(1);
      if (taken) throw new CryptoInputError("That endpoint is already listed", 409);
      Object.assign(set, target, { lastProbeStartedAt: null });
    }
  }
  await db.update(cryptoEndpoints).set(set).where(eq(cryptoEndpoints.id, row.id));
  // A probe of the old address says nothing about the new one.
  if (moved) {
    await db.delete(cryptoEndpointProbes).where(eq(cryptoEndpointProbes.endpointId, row.id));
  }
  return wireEndpoint(organizationId, row.id);
}

/** Remove a manual endpoint and its probes. A discovered one would only come back. */
export async function deleteCryptoEndpoint(
  organizationId: string,
  id: string,
): Promise<CryptoEndpointRow> {
  const row = await endpointRow(organizationId, id);
  if (row.origin !== "manual") {
    throw new CryptoInputError(
      "This endpoint comes from a synced resource and would be found again. Turn it off instead.",
      409,
    );
  }
  await db.delete(cryptoEndpoints).where(eq(cryptoEndpoints.id, row.id));
  return row;
}

/** Store a probe's outcome and drop all but the newest few for its endpoint. */
export async function recordCryptoEndpointProbe(
  endpoint: Pick<CryptoEndpointRow, "id" | "organizationId">,
  outcome: CryptoProbeOutcome,
): Promise<void> {
  await db.insert(cryptoEndpointProbes).values({
    id: randomUUID(),
    endpointId: endpoint.id,
    organizationId: endpoint.organizationId,
    checkedAt: outcome.checkedAt,
    tlsVersion: capped(outcome.tlsVersion),
    negotiatedGroup: capped(outcome.negotiatedGroup),
    hybridSupported: outcome.hybridSupported,
    pqOnlySupported: outcome.pqOnlySupported,
    certificateAlgorithm: capped(outcome.certificate?.algorithm),
    certificateKeySize: outcome.certificate?.keySize ?? null,
    certificateCurve: capped(outcome.certificate?.curve),
    sshBanner: capped(outcome.ssh?.banner),
    sshKexAlgorithms: cappedList(outcome.ssh?.kexAlgorithms),
    sshHostKeyAlgorithms: cappedList(outcome.ssh?.hostKeyAlgorithms),
    errorClass: capped(outcome.errorClass),
  });
  const keep = db
    .select({ id: cryptoEndpointProbes.id })
    .from(cryptoEndpointProbes)
    .where(eq(cryptoEndpointProbes.endpointId, endpoint.id))
    .orderBy(desc(cryptoEndpointProbes.checkedAt))
    .limit(CRYPTO_ENDPOINT_LIMITS.probesKeptPerEndpoint);
  await db
    .delete(cryptoEndpointProbes)
    .where(
      and(
        eq(cryptoEndpointProbes.endpointId, endpoint.id),
        notInArray(cryptoEndpointProbes.id, keep),
      ),
    );
}

/**
 * Claim one endpoint for "probe now". The claim is the cooldown: the row's
 * `last_probe_started_at` moves forward only if it is old enough, in one
 * statement, so two people pressing the button get one probe and one 409.
 */
export async function claimCryptoEndpointNow(
  organizationId: string,
  id: string,
  now = new Date(),
): Promise<CryptoEndpointRow> {
  const row = await endpointRow(organizationId, id);
  const settings = await getCryptoSettings(organizationId);
  if (!settings.probingEnabled) {
    throw new CryptoInputError("Probing is turned off for this organization", 409);
  }
  if (!row.enabled) throw new CryptoInputError("This endpoint is turned off", 409);
  const cooldown = new Date(now.getTime() - CRYPTO_ENDPOINT_LIMITS.probeNowCooldownSeconds * 1000);
  const [claimed] = await db
    .update(cryptoEndpoints)
    .set({ lastProbeStartedAt: now })
    .where(
      and(
        eq(cryptoEndpoints.id, row.id),
        or(
          isNull(cryptoEndpoints.lastProbeStartedAt),
          lt(cryptoEndpoints.lastProbeStartedAt, cooldown),
        ),
      ),
    )
    .returning();
  if (!claimed) {
    throw new CryptoInputError(
      `This endpoint was probed less than ${CRYPTO_ENDPOINT_LIMITS.probeNowCooldownSeconds} seconds ago`,
      409,
    );
  }
  return claimed;
}

/**
 * Claim up to `limit` of an organisation's endpoints that are due: enabled
 * and not probed in the last day, never probed first. `FOR UPDATE SKIP
 * LOCKED` plus moving `last_probe_started_at` in the same statement means
 * replicas split the work and no endpoint is probed twice.
 */
export async function claimDueCryptoEndpoints(
  organizationId: string,
  limit: number,
  now = new Date(),
): Promise<CryptoEndpointRow[]> {
  if (limit <= 0) return [];
  const before = new Date(now.getTime() - CRYPTO_ENDPOINT_LIMITS.probeIntervalHours * 3_600_000);
  const due = db
    .select({ id: cryptoEndpoints.id })
    .from(cryptoEndpoints)
    .where(
      and(
        eq(cryptoEndpoints.organizationId, organizationId),
        eq(cryptoEndpoints.enabled, true),
        or(
          isNull(cryptoEndpoints.lastProbeStartedAt),
          lt(cryptoEndpoints.lastProbeStartedAt, before),
        ),
      ),
    )
    .orderBy(sql`${cryptoEndpoints.lastProbeStartedAt} asc nulls first`)
    .limit(limit)
    .for("update", { skipLocked: true });
  return db
    .update(cryptoEndpoints)
    .set({ lastProbeStartedAt: now })
    .where(inArray(cryptoEndpoints.id, due))
    .returning();
}

/** How many of the organisation's endpoints had a probe started since `since`. */
export async function countCryptoProbesStartedSince(
  organizationId: string,
  since: Date,
): Promise<number> {
  const [{ count } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(cryptoEndpoints)
    .where(
      and(
        eq(cryptoEndpoints.organizationId, organizationId),
        gte(cryptoEndpoints.lastProbeStartedAt, since),
      ),
    );
  return count;
}
