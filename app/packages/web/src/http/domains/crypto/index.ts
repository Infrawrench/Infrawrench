/**
 * Quantum readiness: `/api/org/:orgId/crypto`, the handlers.
 *
 * The inventory is assembled in server-core (`crypto/feed.ts`): a read over
 * synced resources, held keys and stored probes, with no provider call, so
 * every read here runs on the edge. The one route that opens a connection is
 * "probe now", a gateway route (`edge/gateway-routes.ts`); its module is
 * imported on use, so nothing else in the domain loads it.
 *
 * The second group, `cryptoCode`, is the GitHub half (`code-crypto/` in
 * server-core): the repositories listed for scanning and what the scanner
 * found on their default branches. All of it is Postgres too. "Scan now"
 * leaves a request on the repository's row for the github-watcher and never
 * calls GitHub, so it needs no gateway listing.
 */
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HttpServerResponse } from "effect/http";
import {
  CodeCryptoAssetList,
  CodeCryptoRepository,
  CodeCryptoRepositoryList,
  CodeCryptoSettings,
  CryptoApi,
  CryptoAssetList,
  CryptoDismissal,
  CryptoEndpoint,
  CryptoEndpointList,
  CryptoForgeLink,
  CryptoSettings,
  CryptoSummary,
  notFound,
} from "@infrawrench/api-contract";
import type { CryptoPriority } from "@infrawrench/client-core";
import {
  codeCryptoCbomAssets,
  listCodeCryptoAssets,
} from "@infrawrench/server-core/code-crypto/assets";
import {
  dismissCodeCryptoAsset,
  restoreCodeCryptoAsset,
} from "@infrawrench/server-core/code-crypto/dismissals";
import {
  createCodeCryptoRepository,
  deleteCodeCryptoRepository,
  listCodeCryptoRepositories,
  requestCodeCryptoScan,
  updateCodeCryptoRepository,
} from "@infrawrench/server-core/code-crypto/repositories";
import {
  getCodeCryptoSettings,
  updateCodeCryptoSettings,
} from "@infrawrench/server-core/code-crypto/settings";
import { dismissCryptoAsset, restoreCryptoAsset } from "@infrawrench/server-core/crypto/dismissals";
import {
  createCryptoEndpoint,
  deleteCryptoEndpoint,
  listCryptoEndpoints,
  updateCryptoEndpoint,
} from "@infrawrench/server-core/crypto/endpoints";
import { CryptoInputError } from "@infrawrench/server-core/crypto/errors";
import {
  cryptoForgeLink,
  exportCryptoCbom,
  filterCryptoInventory,
  listCryptoInventory,
  summarizeCryptoInventory,
} from "@infrawrench/server-core/crypto/feed";
import {
  getCryptoSettings,
  toWireCryptoSettings,
  updateCryptoSettings,
} from "@infrawrench/server-core/crypto/settings";
import { logAudit } from "../../../services/audit";
import { makeDomain } from "../../domain";
import { fireAndForget, legacy } from "../../legacy";
import { holdsPermission, OrgPrincipal } from "../../principal";
import { inputRefusals, refusalCall, refusalsOf } from "../../refusals";
import { respond } from "../../response";

const cryptoStore = refusalsOf(CryptoInputError);

const audit = Effect.fn("crypto.audit")(function* (
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown> = {},
) {
  const { organizationId, session } = yield* OrgPrincipal;
  yield* fireAndForget(() =>
    logAudit({
      organizationId,
      userId: session.userId,
      action,
      entityType,
      entityId,
      metadata,
    }),
  );
});

/**
 * The inventory as this caller may see it: the organisation's SSH keys are
 * named in it only for someone who could list them anyway.
 */
const readInventory = Effect.fn("crypto.readInventory")(function* () {
  const { organizationId } = yield* OrgPrincipal;
  const includeSshKeys = yield* holdsPermission("ssh-keys:read");
  return yield* legacy(() => listCryptoInventory(organizationId, { includeSshKeys }));
});

const CryptoHandlers = HttpApiBuilder.group(CryptoApi, "crypto", (handlers) =>
  handlers
    .handle("summary", () =>
      Effect.gen(function* () {
        const inventory = yield* readInventory();
        return yield* respond(CryptoSummary)(summarizeCryptoInventory(inventory));
      }),
    )
    .handle("assets", ({ query }) =>
      Effect.gen(function* () {
        const inventory = yield* readInventory();
        return yield* respond(CryptoAssetList)(
          filterCryptoInventory(inventory, {
            source: query.source,
            status: query.status,
            priority:
              query.priority === undefined ? undefined : (Number(query.priority) as CryptoPriority),
            accountId: query.accountId,
            dismissed: query.dismissed === "true",
            limit: query.limit,
          }),
        );
      }),
    )
    .handle("dismiss", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId, session } = yield* OrgPrincipal;
        const dismissal = yield* refusalCall(cryptoStore, inputRefusals, () =>
          dismissCryptoAsset(organizationId, {
            assetKey: payload.assetKey,
            reason: payload.reason ?? null,
            userId: session.userId ?? null,
          }),
        );
        yield* audit("crypto.asset.dismissed", "crypto-asset", dismissal.assetKey, {
          reason: dismissal.reason,
        });
        return yield* respond(CryptoDismissal)(dismissal);
      }),
    )
    .handle("restore", ({ query }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const removed = yield* legacy(() => restoreCryptoAsset(organizationId, query.assetKey));
        if (!removed) return yield* notFound("That asset is not dismissed");
        yield* audit("crypto.asset.restored", "crypto-asset", query.assetKey);
      }),
    )
    .handle("endpoints", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const list = yield* legacy(() => listCryptoEndpoints(organizationId));
        return yield* respond(CryptoEndpointList)(list);
      }),
    )
    .handle("createEndpoint", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId, session } = yield* OrgPrincipal;
        const created = yield* refusalCall(cryptoStore, inputRefusals, () =>
          createCryptoEndpoint(organizationId, payload, session.userId ?? null),
        );
        yield* audit("crypto.endpoint.create", "crypto-endpoint", created.id, {
          host: created.host,
          port: created.port,
          protocol: created.protocol,
        });
        return yield* respond(CryptoEndpoint, { status: 201 })(created);
      }),
    )
    .handle("updateEndpoint", ({ params, payload }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const updated = yield* refusalCall(cryptoStore, inputRefusals, () =>
          updateCryptoEndpoint(organizationId, params.endpointId, payload),
        );
        yield* audit("crypto.endpoint.update", "crypto-endpoint", updated.id, {
          host: updated.host,
          port: updated.port,
          protocol: updated.protocol,
          enabled: updated.enabled,
        });
        return yield* respond(CryptoEndpoint)(updated);
      }),
    )
    .handle("deleteEndpoint", ({ params }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const deleted = yield* refusalCall(cryptoStore, inputRefusals, () =>
          deleteCryptoEndpoint(organizationId, params.endpointId),
        );
        yield* audit("crypto.endpoint.delete", "crypto-endpoint", deleted.id, {
          host: deleted.host,
          port: deleted.port,
          protocol: deleted.protocol,
        });
      }),
    )
    .handle("probeEndpoint", ({ params }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        // Imported on use: this is the module that opens a socket, and only
        // the gateway ever runs this route.
        const probed = yield* refusalCall(cryptoStore, inputRefusals, async () => {
          const { probeCryptoEndpointNow } =
            await import("@infrawrench/server-core/crypto/probe-now");
          return probeCryptoEndpointNow(organizationId, params.endpointId);
        });
        yield* audit("crypto.endpoint.probe", "crypto-endpoint", probed.id, {
          host: probed.host,
          port: probed.port,
          protocol: probed.protocol,
        });
        return yield* respond(CryptoEndpoint)(probed);
      }),
    )
    .handle("getSettings", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const settings = yield* legacy(() => getCryptoSettings(organizationId));
        return yield* respond(CryptoSettings)(toWireCryptoSettings(settings));
      }),
    )
    .handle("updateSettings", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const saved = yield* refusalCall(cryptoStore, inputRefusals, () =>
          updateCryptoSettings(organizationId, payload),
        );
        const wire = toWireCryptoSettings(saved);
        yield* audit("crypto.settings.update", "organization", organizationId, { ...wire });
        return yield* respond(CryptoSettings)(wire);
      }),
    )
    .handle("cbom", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const includeSshKeys = yield* holdsPermission("ssh-keys:read");
        // The code inventory rides along: one document for everything found.
        const { document, omitted } = yield* legacy(async () => {
          const code = await codeCryptoCbomAssets(organizationId);
          return {
            document: await exportCryptoCbom(organizationId, { includeSshKeys }, code.assets),
            omitted: code.omitted,
          };
        });
        return HttpServerResponse.text(document, {
          contentType: "application/vnd.cyclonedx+json",
          headers: {
            "content-disposition": 'attachment; filename="infrawrench-cbom.cdx.json"',
            // Reported, never silent: how many code assets were past the export's cap.
            ...(omitted > 0 ? { "x-infrawrench-code-assets-omitted": String(omitted) } : {}),
          },
        });
      }),
    )
    .handle("forge", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const includeUrl = yield* holdsPermission("git:read");
        const link = yield* legacy(() => cryptoForgeLink(organizationId, { includeUrl }));
        return yield* respond(CryptoForgeLink)(link);
      }),
    ),
);

const CryptoCodeHandlers = HttpApiBuilder.group(CryptoApi, "cryptoCode", (handlers) =>
  handlers
    .handle("listRepositories", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const list = yield* legacy(() => listCodeCryptoRepositories(organizationId));
        return yield* respond(CodeCryptoRepositoryList)(list);
      }),
    )
    .handle("createRepository", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId, session } = yield* OrgPrincipal;
        const created = yield* refusalCall(cryptoStore, inputRefusals, () =>
          createCodeCryptoRepository(organizationId, payload, session.userId ?? null),
        );
        yield* audit("crypto.code.repository.create", "crypto-code-repository", created.id, {
          repo: created.repo,
          installationId: created.installationId,
        });
        return yield* respond(CodeCryptoRepository, { status: 201 })(created);
      }),
    )
    .handle("updateRepository", ({ params, payload }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const updated = yield* refusalCall(cryptoStore, inputRefusals, () =>
          updateCodeCryptoRepository(organizationId, params.repositoryId, payload),
        );
        yield* audit("crypto.code.repository.update", "crypto-code-repository", updated.id, {
          repo: updated.repo,
          enabled: updated.enabled,
        });
        return yield* respond(CodeCryptoRepository)(updated);
      }),
    )
    .handle("deleteRepository", ({ params }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const deleted = yield* refusalCall(cryptoStore, inputRefusals, () =>
          deleteCodeCryptoRepository(organizationId, params.repositoryId),
        );
        yield* audit("crypto.code.repository.delete", "crypto-code-repository", deleted.id, {
          repo: deleted.repo,
        });
      }),
    )
    .handle("scanRepository", ({ params }) =>
      Effect.gen(function* () {
        const { organizationId, session } = yield* OrgPrincipal;
        const queued = yield* refusalCall(cryptoStore, inputRefusals, () =>
          requestCodeCryptoScan(organizationId, params.repositoryId, session.userId ?? null),
        );
        yield* audit("crypto.code.repository.scan", "crypto-code-repository", queued.id, {
          repo: queued.repo,
        });
        return yield* respond(CodeCryptoRepository, { status: 202 })(queued);
      }),
    )
    .handle("listAssets", ({ query }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const list = yield* legacy(() =>
          listCodeCryptoAssets(organizationId, {
            repositoryId: query.repositoryId,
            status: query.status,
            priority:
              query.priority === undefined ? undefined : (Number(query.priority) as CryptoPriority),
            usage: query.usage,
            path: query.path,
            dismissed: query.dismissed === "true",
            limit: query.limit,
          }),
        );
        return yield* respond(CodeCryptoAssetList)(list);
      }),
    )
    .handle("dismissAsset", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId, session } = yield* OrgPrincipal;
        const { repo, ...dismissal } = yield* refusalCall(cryptoStore, inputRefusals, () =>
          dismissCodeCryptoAsset(organizationId, {
            repositoryId: payload.repositoryId,
            assetKey: payload.assetKey,
            reason: payload.reason ?? null,
            userId: session.userId ?? null,
          }),
        );
        yield* audit("crypto.code.asset.dismissed", "crypto-code-asset", dismissal.assetKey, {
          repo,
          reason: dismissal.reason,
        });
        return yield* respond(CryptoDismissal)(dismissal);
      }),
    )
    .handle("restoreAsset", ({ query }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const removed = yield* refusalCall(cryptoStore, inputRefusals, () =>
          restoreCodeCryptoAsset(organizationId, query.repositoryId, query.assetKey),
        );
        if (!removed) return yield* notFound("That asset is not dismissed");
        yield* audit("crypto.code.asset.restored", "crypto-code-asset", query.assetKey, {
          repositoryId: query.repositoryId,
        });
      }),
    )
    .handle("getCodeSettings", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const settings = yield* legacy(() => getCodeCryptoSettings(organizationId));
        return yield* respond(CodeCryptoSettings)(settings);
      }),
    )
    .handle("updateCodeSettings", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const saved = yield* legacy(() => updateCodeCryptoSettings(organizationId, payload));
        yield* audit("crypto.code.settings.update", "organization", organizationId, { ...saved });
        return yield* respond(CodeCryptoSettings)(saved);
      }),
    ),
);

export const cryptoDomain = makeDomain(
  "crypto",
  CryptoApi,
  Layer.mergeAll(CryptoHandlers, CryptoCodeHandlers),
);
