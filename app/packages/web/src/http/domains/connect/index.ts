/**
 * Connect: `/api/org/:orgId/connect`, the handlers.
 *
 * Every plugin client call (resolving a source output, listing namespaces,
 * importing a secret) runs inside `legacy`, so the client's egress scope is
 * entered inside the request's scopes.
 */
import { shellQuote } from "@infrawrench/client-core";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { SecretExportTemplate } from "@infrawrench/plugin-base";
import {
  BadRequest,
  badRequest,
  ConnectApi,
  ConnectTemplatesResponse,
  notFound,
  ok,
} from "@infrawrench/api-contract";
import { db } from "../../../db/client";
import { sshKeys } from "../../../db/schema";
import { buildAad, decrypt } from "../../../services/encryption";
import { getPlugin } from "../../../plugins/loader";
import { getClientForAccount } from "../../../services/plugin-clients";
import { sshExec } from "../../../services/ssh";
import { resolveSafeHost } from "../../../services/host-validation";
import { makeDomain } from "../../domain";
import { legacy, legacyTry } from "../../legacy";
import { OrgPrincipal } from "../../principal";
import { respond } from "../../response";
import { hostKeyTrustRefusal } from "../ssh-host-key-trust";

/**
 * Defense in depth: even with the quote-escape below, banning shell
 * metacharacters guards against shells with non-standard quoting behavior.
 */
const SAFE_FILE_PATH = /^[A-Za-z0-9._/-]+$/;

type SourceClient = NonNullable<Awaited<ReturnType<typeof getClientForAccount>>>;

function connectionEntries(
  template: SecretExportTemplate,
  overrides: Readonly<Record<string, string>>,
  environment: boolean,
) {
  const seen = new Set<string>();
  return template.entries.map(({ envKey, outputKey }) => {
    const key = Object.hasOwn(overrides, outputKey) ? overrides[outputKey]! : envKey;
    const valid = environment
      ? /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
      : /^[-A-Za-z0-9._]+$/.test(key);
    if (!valid || seen.has(key)) return null;
    seen.add(key);
    return { envKey: key, outputKey };
  });
}

/** Every template entry the source resolves, keyed by its (possibly overridden) env key. */
const resolveTemplateOutputs = (
  source: SourceClient,
  entries: SecretExportTemplate["entries"],
  input: {
    readonly sourceAccountId: string;
    readonly sourceResourceId: string;
    readonly sourceResourceTypeId: string;
    readonly sourceExternalId?: string | undefined;
  },
) =>
  legacy(async () => {
    const data: Record<string, string> = Object.create(null);
    for (const entry of entries) {
      const envKey = entry.envKey;
      try {
        data[envKey] = await source.client.resolveOutput(
          input.sourceResourceTypeId,
          input.sourceExternalId ?? input.sourceResourceId,
          entry.outputKey,
          input.sourceAccountId,
        );
      } catch {
        // An output the source cannot resolve is left out; field-based
        // fallback is not available server-side.
      }
    }
    return data;
  });

const ConnectHandlers = HttpApiBuilder.group(ConnectApi, "connect", (handlers) =>
  handlers
    /**
     * The secret export templates a source resource type offers, plus what the
     * target can take (namespaces for Kubernetes).
     */
    .handle("templates", ({ payload: input }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const sourceLoaded = yield* legacy(() => getPlugin(input.sourcePluginId));
        if (!sourceLoaded) return yield* notFound("Source plugin not found");

        let resourceType = sourceLoaded.plugin.resourceTypes.find(
          (t) => t.id === input.sourceResourceTypeId,
        );
        // Account-level drops: pick the first type that has templates.
        if (
          !resourceType?.secretExportTemplates?.length &&
          input.sourceResourceTypeId === "__account__"
        ) {
          resourceType = sourceLoaded.plugin.resourceTypes.find(
            (t) => (t.secretExportTemplates?.length ?? 0) > 0,
          );
        }
        const templates: SecretExportTemplate[] = resourceType?.secretExportTemplates ?? [];

        const targetLoaded = yield* legacy(() => getPlugin(input.targetPluginId));
        const supportsSecretImport = targetLoaded?.plugin.manifest.supportsSecretImport ?? false;

        const namespaces = supportsSecretImport
          ? yield* legacy(async (): Promise<string[]> => {
              const targetCtx = await getClientForAccount(input.targetAccountId, organizationId);
              if (!targetCtx?.client.listNamespacesForImport) return [];
              try {
                return await targetCtx.client.listNamespacesForImport("");
              } catch {
                return []; // best-effort
              }
            })
          : [];

        return yield* respond(ConnectTemplatesResponse)({
          templates: templates.map(({ id, displayName, description, entries }) => ({
            id,
            label: displayName,
            entries,
            ...(description !== undefined ? { description } : {}),
          })),
          effectiveResourceTypeId: resourceType?.id ?? input.sourceResourceTypeId,
          supportsSecretImport,
          namespaces,
        });
      }),
    )
    /** Create a secret in the target (e.g. Kubernetes) from the source resource's outputs. */
    .handle("secretExport", ({ payload: input }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const sourceCtx = yield* legacy(() =>
          getClientForAccount(input.sourceAccountId, organizationId),
        );
        if (!sourceCtx) return yield* notFound("Source account not found");

        const sourceResourceType = sourceCtx.plugin.resourceTypes.find(
          (t) => t.id === input.sourceResourceTypeId,
        );
        let template = sourceResourceType?.secretExportTemplates?.find(
          (t) => t.id === input.templateId,
        );
        if (!template && input.sourceResourceTypeId === "__account__") {
          for (const rt of sourceCtx.plugin.resourceTypes) {
            template = rt.secretExportTemplates?.find((t) => t.id === input.templateId);
            if (template) break;
          }
        }
        if (!template) return yield* notFound("Template not found");

        const entries = connectionEntries(template, input.keyOverrides, false);
        if (!entries.every((entry) => entry !== null)) {
          return yield* badRequest("Choose valid, unique key names.");
        }
        const data = yield* resolveTemplateOutputs(sourceCtx, entries, input);
        if (Object.keys(data).length === 0) {
          return yield* badRequest("Could not resolve any outputs from the source resource");
        }

        const targetCtx = yield* legacy(() =>
          getClientForAccount(input.targetAccountId, organizationId),
        );
        if (!targetCtx) return yield* notFound("Target account not found");
        const importSecret = targetCtx.client.importSecret;
        if (!importSecret) {
          return yield* badRequest("Target plugin does not support secret import");
        }
        yield* legacy(() =>
          importSecret.call(targetCtx.client, "", {
            namespace: input.namespace,
            secretName: input.secretName,
            data,
          }),
        );
        return ok;
      }),
    )
    /** Write the source resource's outputs as environment variables to a file on an SSH target. */
    .handle("envDeploy", ({ payload: input }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        // SSRF: `targetSshHost` is request body, so this route lets anyone with
        // `resources:execute` pick the destination outright, and here it also
        // decides where the source's secrets get written. Vet it and keep the
        // address: `sshExec` dials what it is given.
        const dialAddress = yield* legacyTry(
          () => resolveSafeHost(input.targetSshHost),
          (error) =>
            new BadRequest({ error: error instanceof Error ? error.message : "Invalid SSH host" }),
        );

        const sourceCtx = yield* legacy(() =>
          getClientForAccount(input.sourceAccountId, organizationId),
        );
        if (!sourceCtx) return yield* notFound("Source account not found");

        let template: SecretExportTemplate | undefined;
        for (const rt of sourceCtx.plugin.resourceTypes) {
          template = rt.secretExportTemplates?.find((t) => t.id === input.templateId);
          if (template) break;
        }
        if (!template) return yield* notFound("Template not found");

        const entries = connectionEntries(template, input.keyOverrides, true);
        if (!entries.every((entry) => entry !== null)) {
          return yield* badRequest("Choose valid, unique key names.");
        }
        const data = yield* resolveTemplateOutputs(sourceCtx, entries, input);
        if (Object.keys(data).length === 0) {
          return yield* badRequest("Could not resolve any outputs from the source resource");
        }

        const filePath = input.filePath;
        if (!SAFE_FILE_PATH.test(filePath)) {
          return yield* badRequest(
            "Invalid filePath: only letters, digits, '.', '_', '/' and '-' are allowed",
          );
        }

        const [keyRow] = yield* legacy(() =>
          db
            .select({
              encryptedPrivateKey: sshKeys.encryptedPrivateKey,
              privateKeyIv: sshKeys.privateKeyIv,
            })
            .from(sshKeys)
            .where(and(eq(sshKeys.id, input.sshKeyId), eq(sshKeys.organizationId, organizationId)))
            .limit(1),
        );
        if (!keyRow) return yield* notFound("SSH key not found");
        const { encryptedPrivateKey, privateKeyIv } = keyRow;
        if (!encryptedPrivateKey || !privateKeyIv) {
          return yield* badRequest("SSH key has no private key data");
        }
        const privateKey = yield* legacy(() =>
          decrypt(
            encryptedPrivateKey,
            privateKeyIv,
            buildAad("sshKey", input.sshKeyId, "privateKey"),
          ),
        );

        // Pass the file on stdin. Neither a process list nor an error
        // returned by the remote command should contain the resolved values.
        if (Object.values(data).some((value) => /[\r\n\0]/.test(value))) {
          return yield* badRequest(
            "The template contains a value that cannot be written on one line.",
          );
        }
        const content =
          Object.entries(data)
            .map(([k, v]) =>
              input.format === "profile" ? `export ${k}=${shellQuote(v)}` : `${k}=${v}`,
            )
            .join("\n") + "\n";
        const command = `umask 077 && cat ${input.append ? ">>" : ">"} ${shellQuote(filePath)}`;
        yield* legacyTry(
          () =>
            sshExec(
              organizationId,
              {
                // Identity stays the name the operator typed, so the host-key pin
                // is the one they already trust; only the socket goes to `dialAddress`.
                host: input.targetSshHost,
                port: 22,
                username: input.sshUsername,
                privateKey,
              },
              command,
              { dialAddress },
              content,
            ),
          hostKeyTrustRefusal,
        );
        return ok;
      }),
    ),
);

export const connectDomain = makeDomain("connect", ConnectApi, ConnectHandlers);
