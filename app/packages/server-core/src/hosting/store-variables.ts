/**
 * Hosting variables, by (project, environment, service, name). A secret is
 * sealed with `encryption.ts`, bound to its row, and never returned or
 * logged: readers get `{ kind: "secret", set: true }`, and only the deploy
 * engine opens it (`openHostingSecret`) to hand it to a release's targets. A
 * database reference names a node of the same project and resolves at each
 * release.
 */
import { and, eq, isNull } from "drizzle-orm";
import { validateHostingVariableName, type HostingVariable } from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { buildAad, decrypt, encrypt } from "../encryption.js";
import { hostingDatabases, hostingVariables } from "../db/hosting-schema.js";
import type { HostingActor } from "./engine.js";
import {
  badRequest,
  conflict,
  newHostingId,
  notFound,
  requireEnvironment,
  requireProject,
  requireService,
  toHostingVariable,
  type HostingVariableRow,
} from "./store-shared.js";

/** What a value may hold. Larger belongs in a file, not an environment variable. */
export const MAX_HOSTING_VARIABLE_BYTES = 32 * 1024;

const OUTPUT_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

export type HostingVariableValueInput =
  | { kind: "plain"; value: string }
  | { kind: "secret"; value: string }
  | { kind: "database"; databaseId: string; output: string };

export interface HostingVariableUpsertInput {
  name: string;
  environmentId?: string | null;
  serviceId?: string | null;
  value: HostingVariableValueInput;
}

const aadFor = (variableId: string) => buildAad("hostingVariable", variableId, "value");

/**
 * Seal a secret for `hosting_variables.sealed_value`: `<iv>.<ciphertext>`,
 * the ciphertext bound to the row's id, so it cannot be moved to another.
 * (The IV is base64 and never holds a dot; the ciphertext starts `v2:`.)
 */
export async function sealHostingSecret(variableId: string, plaintext: string): Promise<string> {
  const { ciphertext, iv } = await encrypt(plaintext, aadFor(variableId));
  return `${iv}.${ciphertext}`;
}

/** Open a sealed secret. For the deploy engine only: the value never reaches an API answer. */
export async function openHostingSecret(variableId: string, sealed: string): Promise<string> {
  const dot = sealed.indexOf(".");
  if (dot <= 0) throw new Error(`hosting: variable ${variableId} has a malformed sealed value`);
  return decrypt(sealed.slice(dot + 1), sealed.slice(0, dot), aadFor(variableId));
}

function checkValueSize(value: string): void {
  if (new TextEncoder().encode(value).length > MAX_HOSTING_VARIABLE_BYTES) {
    throw badRequest(`A value is at most ${MAX_HOSTING_VARIABLE_BYTES / 1024} KiB`);
  }
}

/** Create or replace a variable. A secret's value is sealed before it is stored. */
export async function upsertHostingVariable(
  actor: HostingActor,
  projectId: string,
  input: HostingVariableUpsertInput,
): Promise<HostingVariable> {
  await requireProject(actor.organizationId, projectId);
  const name = input.name.trim();
  const nameProblem = validateHostingVariableName(name);
  if (nameProblem) throw badRequest(nameProblem);
  const environmentId = input.environmentId ?? null;
  const serviceId = input.serviceId ?? null;
  if (environmentId !== null) await requireEnvironment(projectId, environmentId);
  if (serviceId !== null) await requireService(projectId, serviceId);

  const value = input.value;
  if (value.kind === "database") {
    if (!OUTPUT_NAME.test(value.output)) {
      throw badRequest("The database output is a name like `url` or `host`");
    }
    const [database] = await db
      .select({ id: hostingDatabases.id })
      .from(hostingDatabases)
      .where(
        and(eq(hostingDatabases.id, value.databaseId), eq(hostingDatabases.projectId, projectId)),
      )
      .limit(1);
    if (!database) throw badRequest("That database is not part of this project");
  } else {
    checkValueSize(value.value);
  }

  const scope = and(
    eq(hostingVariables.projectId, projectId),
    environmentId === null
      ? isNull(hostingVariables.environmentId)
      : eq(hostingVariables.environmentId, environmentId),
    serviceId === null
      ? isNull(hostingVariables.serviceId)
      : eq(hostingVariables.serviceId, serviceId),
    eq(hostingVariables.name, name),
  );

  try {
    const row = await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(hostingVariables).where(scope).limit(1);
      const id = existing?.id ?? newHostingId();
      const values = {
        kind: value.kind,
        plainValue: value.kind === "plain" ? value.value : null,
        sealedValue: value.kind === "secret" ? await sealHostingSecret(id, value.value) : null,
        databaseId: value.kind === "database" ? value.databaseId : null,
        databaseOutput: value.kind === "database" ? value.output : null,
        updatedAt: new Date(),
      };
      if (existing) {
        const [updated] = await tx
          .update(hostingVariables)
          .set(values)
          .where(eq(hostingVariables.id, id))
          .returning();
        return updated!;
      }
      const [inserted] = await tx
        .insert(hostingVariables)
        .values({
          id,
          projectId,
          organizationId: actor.organizationId,
          environmentId,
          serviceId,
          name,
          ...values,
        })
        .returning();
      return inserted!;
    });
    return toHostingVariable(row);
  } catch (err) {
    // Two writers creating the same name at once: the second is told so.
    if (isUniqueViolation(err)) throw conflict(`${name} was just set by someone else; try again`);
    throw err;
  }
}

export async function deleteHostingVariable(
  actor: HostingActor,
  projectId: string,
  variableId: string,
): Promise<HostingVariable> {
  await requireProject(actor.organizationId, projectId);
  const [row] = await db
    .delete(hostingVariables)
    .where(and(eq(hostingVariables.id, variableId), eq(hostingVariables.projectId, projectId)))
    .returning();
  if (!row) throw notFound("Variable not found");
  return toHostingVariable(row satisfies HostingVariableRow);
}
