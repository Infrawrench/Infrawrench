import { Schema } from "effect";
import { GitPermissionSchema, GitProviderSchema } from "./common";

export const BrandingThemeSchema = Schema.Struct({
  accentColor: Schema.String,
  surfaceColor: Schema.String,
  textColor: Schema.String,
  borderRadius: Schema.String,
  fontFamily: Schema.optional(Schema.String),
  colorScheme: Schema.Literals(["light", "dark", "auto"]),
});

export const BrandingProfileSchema = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  name: Schema.String,
  displayName: Schema.String,
  customDomain: Schema.NullOr(Schema.String),
  customDomainStatus: Schema.Literals(["none", "pending", "active", "failed"]),
  supportUrl: Schema.NullOr(Schema.String),
  privacyUrl: Schema.NullOr(Schema.String),
  termsUrl: Schema.NullOr(Schema.String),
  hidePoweredBy: Schema.Boolean,
  theme: BrandingThemeSchema,
  copy: Schema.Record(Schema.String, Schema.String),
  byoGithubConfigured: Schema.Boolean,
  byoGithubSlug: Schema.NullOr(Schema.String),
  byoOmbudConfigured: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const UpsertBrandingProfilePayloadSchema = Schema.Struct({
  name: Schema.String,
  displayName: Schema.String,
  customDomain: Schema.optional(Schema.NullOr(Schema.String)),
  supportUrl: Schema.optional(Schema.NullOr(Schema.String)),
  privacyUrl: Schema.optional(Schema.NullOr(Schema.String)),
  termsUrl: Schema.optional(Schema.NullOr(Schema.String)),
  hidePoweredBy: Schema.optional(Schema.Boolean),
  theme: Schema.optional(BrandingThemeSchema),
  copy: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  byoGithubAppId: Schema.optional(Schema.String),
  byoGithubSlug: Schema.optional(Schema.String),
  byoGithubClientId: Schema.optional(Schema.String),
  byoGithubClientSecret: Schema.optional(Schema.String),
  byoGithubPrivateKeyPem: Schema.optional(Schema.String),
  byoOmbudClientId: Schema.optional(Schema.String),
  byoOmbudClientSecret: Schema.optional(Schema.String),
});

export const CreateConnectSessionPayloadSchema = Schema.Struct({
  machineId: Schema.String,
  endUserId: Schema.String,
  providers: Schema.optional(Schema.Array(GitProviderSchema)),
  permissions: Schema.optional(GitPermissionSchema),
  allowedPushRefPrefix: Schema.optional(Schema.String),
  clone: Schema.optional(
    Schema.Struct({
      targetPath: Schema.optional(Schema.String),
      branch: Schema.optional(Schema.String),
      depth: Schema.optional(Schema.Number),
      autoClone: Schema.optional(Schema.Boolean),
    }),
  ),
  returnUrl: Schema.optional(Schema.String),
  webhookUrl: Schema.optional(Schema.String),
  brandingId: Schema.optional(Schema.String),
});

export const ConnectSessionSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  endUserId: Schema.String,
  brandingId: Schema.NullOr(Schema.String),
  providers: Schema.Array(GitProviderSchema),
  permissions: GitPermissionSchema,
  allowedPushRefPrefix: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "authorized", "completed", "expired", "cancelled"]),
  url: Schema.String,
  embedToken: Schema.optional(Schema.String),
  expiresAt: Schema.String,
  createdAt: Schema.String,
});

export const GitConnectionSchema = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  endUserId: Schema.String,
  provider: GitProviderSchema,
  externalAccountLogin: Schema.String,
  scopes: Schema.Array(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const GitRemoteRepoSchema = Schema.Struct({
  externalId: Schema.String,
  owner: Schema.String,
  name: Schema.String,
  fullName: Schema.String,
  private: Schema.Boolean,
  defaultBranch: Schema.String,
  pushedAt: Schema.NullOr(Schema.String),
});

export const MachineRepoBindingSchema = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  connectionId: Schema.String,
  provider: GitProviderSchema,
  repoOwner: Schema.String,
  repoName: Schema.String,
  defaultBranch: Schema.String,
  targetPath: Schema.String,
  permissions: GitPermissionSchema,
  allowedPushRefPrefix: Schema.NullOr(Schema.String),
  proxyRemoteUrl: Schema.String,
  lastSyncedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

export const BindMachineRepoPayloadSchema = Schema.Struct({
  connectionId: Schema.String,
  repoOwner: Schema.String,
  repoName: Schema.String,
  repoExternalId: Schema.optional(Schema.String),
  defaultBranch: Schema.optional(Schema.String),
  targetPath: Schema.optional(Schema.String),
  permissions: Schema.optional(GitPermissionSchema),
  allowedPushRefPrefix: Schema.optional(Schema.String),
});
