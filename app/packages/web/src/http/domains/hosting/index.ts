/**
 * Hosting: `/api/org/:orgId/hosting`, the organization-level Neon/AWS hosting
 * limits, usage summary, and hosted projects endpoints.
 */
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  badRequest,
  OrgHostingApi,
  OrgHostingProjectListSchema,
  OrgHostingSettingsSchema,
  OrgHostingUsageSummarySchema,
} from "@infrawrench/api-contract";
import { getOrgHostingUsage } from "@infrawrench/server-core/hosting/billing";
import {
  getOrgHostingSettings,
  HostingSettingsValidationError,
  listOrgHostingProjects,
  updateOrgHostingSettings,
} from "@infrawrench/server-core/hosting/settings";
import { logAudit } from "../../../services/audit";
import { makeDomain } from "../../domain";
import { fireAndForget, legacy, legacyTry } from "../../legacy";
import { OrgPrincipal } from "../../principal";
import { respond } from "../../response";

const validationRefusal = (error: unknown) => {
  if (error instanceof HostingSettingsValidationError) return badRequest(error.message);
  return undefined;
};

const OrgHostingHandlers = HttpApiBuilder.group(OrgHostingApi, "orgHosting", (handlers) =>
  handlers
    .handle("getSettings", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const settings = yield* legacy(() => getOrgHostingSettings(organizationId));
        return yield* respond(OrgHostingSettingsSchema)(settings);
      }),
    )
    .handle("updateSettings", ({ payload }) =>
      Effect.gen(function* () {
        const { organizationId, session, apiKey } = yield* OrgPrincipal;
        const updated = yield* legacyTry(
          () => updateOrgHostingSettings(organizationId, payload, apiKey ? null : session.userId),
          validationRefusal,
        );
        yield* fireAndForget(() =>
          logAudit({
            organizationId,
            userId: session.userId,
            action: "hosting.settings.update",
            entityType: "org_hosting_settings",
            entityId: organizationId,
            metadata: { limits: updated.limits },
          }),
        );
        return yield* respond(OrgHostingSettingsSchema)(updated);
      }),
    )
    .handle("getUsage", ({ query }) =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const summary = yield* legacy(() => getOrgHostingUsage(organizationId, query.month));
        return yield* respond(OrgHostingUsageSummarySchema)(summary);
      }),
    )
    .handle("listProjects", () =>
      Effect.gen(function* () {
        const { organizationId } = yield* OrgPrincipal;
        const projects = yield* legacy(() => listOrgHostingProjects(organizationId));
        return yield* respond(OrgHostingProjectListSchema)({ projects });
      }),
    ),
);

export const hostingDomain = makeDomain("hosting", OrgHostingApi, OrgHostingHandlers);
