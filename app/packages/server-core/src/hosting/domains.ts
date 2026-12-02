/**
 * Custom hostnames: Cloudflare for SaaS custom hostnames on the user-app
 * zone (`HOSTING_CF_ZONE_ID`). The row is recorded `pending` first; the
 * Cloudflare hostname is created from it (here or by the domain pass), and
 * the records the team adds are kept on the row. Once Cloudflare reports the
 * hostname and its certificate `active`, the router is told (the hostname
 * joins the environment's bundle).
 *
 * A hostname under the platform's own domains is refused: the user-app
 * domain's names are ours to hand out, and the app's are not anyone's.
 */
import { and, asc, eq, isNotNull, lte, or, isNull, count } from "drizzle-orm";
import { validateHostingHost, type HostingDomain } from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { hostingDomains } from "../db/hosting-schema.js";
import {
  createCustomHostname,
  deleteCustomHostname,
  getCustomHostname,
  revalidateCustomHostname,
  type CustomHostnameState,
} from "./cloudflare.js";
import { appDomain, customHostnameTarget } from "./config.js";
import type { HostingActor } from "./engine.js";
import { describeError } from "./http.js";
import { markRouterDirty } from "./push.js";
import {
  badRequest,
  conflict,
  hostingLimitsForOrganization,
  newHostingId,
  notFound,
  requireEnvironment,
  requireProject,
  toHostingDomain,
  type HostingDomainRow,
} from "./store-shared.js";

/** Domains the platform keeps for itself, besides the user-app domain. */
const RESERVED_DOMAINS = ["infrawrench.com", "infrawrench.dev"];

/** Why a hostname cannot be a custom domain, or null. */
export function customHostnameProblem(
  hostname: string,
  platformDomains: readonly string[],
): string | null {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  const problem = validateHostingHost(host);
  if (problem) return problem;
  if (!host.includes(".")) return "A custom domain is a full hostname, like app.example.com.";
  if (host.startsWith("*.")) return "Wildcard hostnames are not supported.";
  for (const domain of platformDomains) {
    const d = domain.toLowerCase();
    if (host === d || host.endsWith(`.${d}`)) return `Hostnames under ${d} are the platform's own.`;
  }
  return null;
}

export function platformDomains(): string[] {
  const out = [...RESERVED_DOMAINS];
  try {
    out.push(appDomain());
  } catch {
    // Without HOSTING_APP_DOMAIN nothing can be added anyway.
  }
  return out;
}

/** When to look at a pending hostname again: often at first, then less. */
export function nextDomainCheck(createdAt: Date, now: Date): Date {
  const age = now.getTime() - createdAt.getTime();
  const wait = age < 3_600_000 ? 60_000 : age < 86_400_000 ? 600_000 : 3_600_000;
  return new Date(now.getTime() + wait);
}

/** Write Cloudflare's view of a hostname to its row; tell the router when it went active. */
export async function applyHostnameState(
  domain: HostingDomainRow,
  state: CustomHostnameState | null,
  now = new Date(),
): Promise<HostingDomainRow> {
  const values =
    state === null
      ? {
          status: "failed" as const,
          statusMessage: "Cloudflare no longer has this hostname; remove it and add it again.",
          nextCheckAt: null,
        }
      : {
          providerId: state.id,
          status: state.status,
          verification: state.records,
          statusMessage: state.message,
          nextCheckAt: state.status === "pending" ? nextDomainCheck(domain.createdAt, now) : null,
        };
  const [row] = await db
    .update(hostingDomains)
    .set({ ...values, updatedAt: now })
    .where(eq(hostingDomains.id, domain.id))
    .returning();
  if (domain.status !== "active" && values.status === "active")
    await markRouterDirty(domain.environmentId);
  if (domain.status === "active" && values.status !== "active")
    await markRouterDirty(domain.environmentId);
  return row ?? domain;
}

/** Create the Cloudflare hostname of a recorded row. */
export async function createPendingHostname(domain: HostingDomainRow): Promise<HostingDomainRow> {
  const state = await createCustomHostname(domain.hostname, customHostnameTarget());
  return applyHostnameState(domain, state);
}

/** Look at a hostname again: create it, ask Cloudflare to revalidate a failed one, or read it. */
export async function checkHostname(domain: HostingDomainRow): Promise<HostingDomainRow> {
  if (!domain.providerId) return createPendingHostname(domain);
  const target = customHostnameTarget();
  const state =
    domain.status === "failed"
      ? await revalidateCustomHostname(domain.providerId, target)
      : await getCustomHostname(domain.providerId, target);
  return applyHostnameState(domain, state);
}

export async function addCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  hostname: string,
): Promise<HostingDomain> {
  const project = await requireProject(actor.organizationId, projectId);
  await requireEnvironment(project.id, environmentId);
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  const problem = customHostnameProblem(host, platformDomains());
  if (problem) throw badRequest(problem);
  const limits = await hostingLimitsForOrganization(actor.organizationId);
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(hostingDomains)
    .where(and(eq(hostingDomains.projectId, project.id), eq(hostingDomains.kind, "custom")));
  if (Number(n) >= limits.maxCustomDomains) {
    throw conflict(`The plan allows ${limits.maxCustomDomains} custom domains per project.`);
  }
  let row: HostingDomainRow;
  try {
    const [inserted] = await db
      .insert(hostingDomains)
      .values({
        id: newHostingId(),
        environmentId,
        projectId: project.id,
        organizationId: actor.organizationId,
        hostname: host,
        kind: "custom",
        status: "pending",
        verification: [],
        nextCheckAt: new Date(),
      })
      .returning();
    row = inserted!;
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`${host} is already in use.`);
    throw err;
  }
  try {
    row = await createPendingHostname(row);
  } catch (err) {
    // Recorded: the domain pass creates it. The answer still shows the row.
    console.error(`[hosting] custom hostname ${row.id} not created yet: ${describeError(err)}`);
  }
  return toHostingDomain(row);
}

async function requireDomain(projectId: string, environmentId: string, domainId: string) {
  const [row] = await db
    .select()
    .from(hostingDomains)
    .where(
      and(
        eq(hostingDomains.id, domainId),
        eq(hostingDomains.projectId, projectId),
        eq(hostingDomains.environmentId, environmentId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Domain not found");
  return row;
}

export async function verifyCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<HostingDomain> {
  const project = await requireProject(actor.organizationId, projectId);
  const domain = await requireDomain(project.id, environmentId, domainId);
  if (domain.kind !== "custom") return toHostingDomain(domain);
  return toHostingDomain(await checkHostname(domain));
}

export async function removeCustomDomain(
  actor: HostingActor,
  projectId: string,
  environmentId: string,
  domainId: string,
): Promise<void> {
  const project = await requireProject(actor.organizationId, projectId);
  const domain = await requireDomain(project.id, environmentId, domainId);
  if (domain.kind !== "custom") throw conflict("The platform hostname goes with its environment.");
  if (domain.providerId) await deleteCustomHostname(domain.providerId);
  await db.delete(hostingDomains).where(eq(hostingDomains.id, domain.id));
  if (domain.status === "active") await markRouterDirty(domain.environmentId);
}

/** The domain pass: every pending (or never created) custom hostname that is due. */
export async function runDomainPass(limit = 50, now = new Date()): Promise<number> {
  const due = await db
    .select()
    .from(hostingDomains)
    .where(
      and(
        eq(hostingDomains.kind, "custom"),
        eq(hostingDomains.status, "pending"),
        or(isNull(hostingDomains.nextCheckAt), lte(hostingDomains.nextCheckAt, now)),
      ),
    )
    .orderBy(asc(hostingDomains.nextCheckAt))
    .limit(limit);
  let checked = 0;
  for (const domain of due) {
    try {
      await checkHostname(domain);
      checked++;
    } catch (err) {
      console.error(`[hosting] custom hostname ${domain.id} check failed: ${describeError(err)}`);
      await db
        .update(hostingDomains)
        .set({ nextCheckAt: nextDomainCheck(domain.createdAt, now) })
        .where(eq(hostingDomains.id, domain.id));
    }
  }
  return checked;
}

/** Custom hostnames of an environment that exist at Cloudflare, for teardown. */
export async function providerHostnames(environmentId: string) {
  return db
    .select()
    .from(hostingDomains)
    .where(
      and(eq(hostingDomains.environmentId, environmentId), isNotNull(hostingDomains.providerId)),
    );
}
