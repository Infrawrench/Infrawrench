import {
  FORGE_LIMITS,
  FREE_CI_VCPU_MINUTES_PER_MONTH,
  SITE_ORIGIN,
  claimUrl,
} from "@infrawrench/git-contract";
import { defineMockHandlers, notFound } from "../define";
import { APP_URL, createRepository, namespaces, repositories, requireUser } from "../db";

export default defineMockHandlers({
  temporary: {
    createOrg: ({ payload }) => {
      const slug = payload.slug ?? `${(payload.name ?? "temp-org").toLowerCase()}-a1b2c3`;
      return {
        id: "temp-org-1",
        kind: "org",
        namespace: slug,
        username: null,
        organizationId: "org-temp-1",
        displayName: payload.name ?? "Temporary organisation",
        token: "iwg_mock_temporary_token_000000000000000000000000",
        gitUsername: slug,
        claimCode: "K7MP-2Q9X",
        claimUrl: claimUrl("K7MP-2Q9X", SITE_ORIGIN),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        ciEnabled: true,
        limits: {
          publicRepositories: "unlimited",
          privateRepositories: FORGE_LIMITS.free.privateRepositories ?? 10,
          privateStorageBytes: FORGE_LIMITS.free.privateStorageBytes,
          ciFreeVcpuMinutesPerMonth: FREE_CI_VCPU_MINUTES_PER_MONTH,
        },
        notice: "Unclaimed temporary organisations are deleted after 7 days.",
      };
    },
    createUser: ({ payload }) => {
      const username = payload.username ?? "temp-user-a1b2c3";
      return {
        id: "temp-user-1",
        kind: "user",
        namespace: username,
        username,
        organizationId: "org-temp-user-1",
        displayName: payload.displayName ?? username,
        token: "iwg_mock_temporary_token_000000000000000000000001",
        gitUsername: username,
        claimCode: "P9WR-4M2K",
        claimUrl: claimUrl("P9WR-4M2K", SITE_ORIGIN),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        ciEnabled: true,
        limits: {
          publicRepositories: "unlimited",
          privateRepositories: FORGE_LIMITS.personal.privateRepositories ?? 5,
          privateStorageBytes: FORGE_LIMITS.personal.privateStorageBytes,
          ciFreeVcpuMinutesPerMonth: FREE_CI_VCPU_MINUTES_PER_MONTH,
        },
        notice: "Unclaimed temporary accounts are deleted after 7 days.",
      };
    },
    status: () => {
      requireUser();
      return {
        id: "temp-org-1",
        kind: "org",
        namespace: "acme-temp-a1b2",
        claimed: false,
        claimedAt: null,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      };
    },
    lookupClaim: ({ payload }) => {
      requireUser();
      const cleaned = payload.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (cleaned !== "K7MP2Q9X" && cleaned !== "P9WR4M2K") {
        throw notFound("That claim code is invalid or expired");
      }
      const isOrg = cleaned === "K7MP2Q9X";
      return {
        id: isOrg ? "temp-org-1" : "temp-user-1",
        kind: isOrg ? "org" : "user",
        namespace: isOrg ? "acme-temp-a1b2" : "alice-temp-a1b2",
        displayName: isOrg ? "Acme" : "Alice",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        repositoryCount: 3,
        repositories: [
          { name: "api-server", visibility: "private" },
          { name: "web-app", visibility: "private" },
          { name: "docs", visibility: "public" },
        ],
        claimerHasUsername: true,
        claimerUsername: "mara",
        claimerOrganizations: namespaces
          .filter((n) => n.kind === "org" && n.organizationId !== null)
          .map((n) => ({
            id: n.organizationId!,
            name: n.displayName ?? n.slug,
            namespace: n.slug,
          })),
      };
    },
    claim: ({ payload }) => {
      requireUser();
      const cleaned = payload.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const isOrg = cleaned === "K7MP2Q9X";
      const targetKind = payload.targetKind ?? (isOrg ? "new" : "user");
      const mockRepos = [
        { name: "api-server", visibility: "private" as const },
        { name: "web-app", visibility: "private" as const },
        { name: "docs", visibility: "public" as const },
      ];

      if (targetKind === "org") {
        const target = namespaces.find(
          (n) => n.kind === "org" && n.organizationId === payload.targetOrganizationId,
        );
        if (!target) throw notFound("No such organisation");
        for (const repo of mockRepos) {
          if (!repositories.some((r) => r.owner.slug === target.slug && r.name === repo.name)) {
            createRepository({
              owner: target.slug,
              name: repo.name,
              description: null,
              visibility: repo.visibility,
              fixture: null,
              language: null,
            });
          }
        }
        return {
          kind: "org",
          namespace: target.slug,
          organizationId: target.organizationId,
          merged: true,
          mergedIntoExistingUser: false,
          repositoriesMoved: mockRepos.length,
          renamedRepositories: [],
        };
      }

      if (targetKind === "user") {
        for (const repo of mockRepos) {
          if (!repositories.some((r) => r.owner.slug === "mara" && r.name === repo.name)) {
            createRepository({
              owner: "mara",
              name: repo.name,
              description: null,
              visibility: repo.visibility,
              fixture: null,
              language: null,
            });
          }
        }
        return {
          kind: "user",
          namespace: "mara",
          organizationId: "org-temp-user-1",
          merged: true,
          mergedIntoExistingUser: true,
          repositoriesMoved: mockRepos.length,
          renamedRepositories: [],
        };
      }

      const slug = isOrg ? payload.newSlug?.trim() || "acme-temp-a1b2" : "mara";
      if (isOrg && !namespaces.some((n) => n.slug.toLowerCase() === slug.toLowerCase())) {
        namespaces.push({
          id: `ns_${slug.toLowerCase()}`,
          slug,
          kind: "org",
          displayName: "Acme",
          description: null,
          avatarUrl: null,
          websiteUrl: null,
          location: null,
          userId: null,
          organizationId: "org-temp-1",
          appUrl: `${APP_URL}/org/org-temp-1`,
          createdAt: new Date().toISOString(),
          plan: "free",
          defaultVisibility: "public",
        });
        for (const repo of mockRepos) {
          if (!repositories.some((r) => r.owner.slug === slug && r.name === repo.name)) {
            createRepository({
              owner: slug,
              name: repo.name,
              description: null,
              visibility: repo.visibility,
              fixture: null,
              language: null,
            });
          }
        }
      }
      return {
        kind: isOrg ? "org" : "user",
        namespace: slug,
        organizationId: isOrg ? "org-temp-1" : "org-temp-user-1",
        merged: false,
        mergedIntoExistingUser: false,
        repositoriesMoved: 0,
        renamedRepositories: [],
      };
    },
  },
});
