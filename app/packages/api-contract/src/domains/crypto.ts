/**
 * Quantum readiness: `/api/org/:orgId/crypto`, the endpoint definitions.
 *
 * The inventory of public-key cryptography in an organisation's
 * infrastructure: what its synced resources use (the fields their plugins
 * flag), the keys Infrawrench holds for it, and what its endpoints negotiate
 * when probed. Computed on read from stored state; no provider is called.
 *
 * Permissions follow posture. Reading is `resources:read`. Accepting an
 * asset is `resources:write`, the trust level of changing the resource it is
 * on, and so is asking for a probe of an endpoint that is already listed.
 * Deciding where probes go (the endpoint list) and whether they run at all
 * (the settings) is `org:settings:write`.
 *
 * A forge repository is the forge's to show, because the forge decides who
 * reads it, so `forge` answers with a link and no counts.
 *
 * GitHub repositories are the second group, `cryptoCode`, under
 * `/crypto/code`: the repositories an organization listed for scanning
 * through its GitHub App installation, what the static scanner found on each
 * one's default branch, and the dismissals of those. Same permissions:
 * reading is `resources:read`, dismissing and asking for a scan
 * `resources:write`, the list of repositories and the settings
 * `org:settings:write`.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import {
  CODE_CRYPTO_SCAN_STATUSES,
  CODE_CRYPTO_SCAN_TRIGGERS,
  CRYPTO_ASSET_KEY_PATTERN,
  CRYPTO_CONFIDENCES,
  CRYPTO_DISMISSAL_REASON_MAX_LENGTH,
  CRYPTO_INVENTORY_SOURCES,
  CRYPTO_NEW_CLASSICAL_SEVERITIES,
  CRYPTO_USAGES,
  QUANTUM_STATUSES,
} from "@infrawrench/client-core";
import { RequiredPermission, SuccessDescription } from "../http/annotations";
import { withApiDefaults } from "../http/api-defaults";
import { BadRequest, Conflict, NotFound } from "../http/errors";
import { OrgAuth } from "../http/middleware-tags";
import { IsoDateTime, OrgId, OrgParams, Uuid } from "../http/schemas/common";
import { maxLength, pattern } from "../schemas";

const QuantumStatus = Schema.Literals(QUANTUM_STATUSES).annotate({
  identifier: "QuantumStatus",
  description:
    "`vulnerable`: RSA, DSA, Diffie-Hellman and elliptic-curve algorithms. `hybrid`: a classical " +
    "and a post-quantum algorithm together. `pq`: post-quantum only. `not-affected`: symmetric " +
    "ciphers and hashes. `unknown`: the algorithm could not be read, which is never counted as safe.",
});

const CryptoPriority = Schema.Literals([1, 2, 3, 4]).annotate({
  identifier: "CryptoPriority",
  description:
    "1: key exchange and encryption (what is recorded today is decrypted later). 2: long-lived " +
    "signing roots, certificates, SSH host keys and stored keys. 3: short-lived authentication " +
    "signatures. 4: inventory signals, and everything already hybrid or post-quantum.",
});

const CryptoInventorySource = Schema.Literals(CRYPTO_INVENTORY_SOURCES).annotate({
  identifier: "CryptoInventorySource",
  description:
    "`infrastructure`: a synced resource's field its plugin flags. `endpoint`: what an endpoint " +
    "negotiated in a probe. `held-key`: a key Infrawrench holds for the organization.",
});

const CryptoProtocol = Schema.Literals(["tls", "ssh"]);

const CryptoAssetLocation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("resource"),
    pluginId: Schema.String,
    accountId: Schema.String,
    resourceTypeId: Schema.String,
    resourceId: Schema.String,
    field: Schema.optionalKey(
      Schema.String.annotate({
        description: "The flagged field or output the value was read from.",
      }),
    ),
    displayName: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("endpoint"),
    host: Schema.String,
    port: Schema.Int,
    protocol: CryptoProtocol,
  }),
  Schema.Struct({
    kind: Schema.Literal("held-key"),
    store: Schema.String.annotate({
      description: "Which store holds the key: `ssh-keys`, `trusted-ssh-hosts`, `ssh-tunnels`.",
    }),
    id: Schema.String,
    label: Schema.optionalKey(Schema.String),
  }),
]).annotate({ identifier: "CryptoAssetLocation" });

export const CryptoDismissal = Schema.Struct({
  assetKey: Schema.String,
  dismissedAt: IsoDateTime.annotate({ description: "When the asset was accepted." }),
  dismissedBy: Schema.NullOr(Schema.String).annotate({
    description: "Display name or email of whoever accepted it; null when unknown.",
  }),
  reason: Schema.NullOr(Schema.String).annotate({
    description: "The operator's note, when they left one.",
  }),
}).annotate({ identifier: "CryptoDismissal" });

export const CryptoAsset = Schema.Struct({
  key: Schema.String.annotate({
    description:
      "The asset's stable identity, which a dismissal is recorded against. Made of where the " +
      "asset is and the algorithm it uses, so a key rotated to another algorithm is a new asset.",
  }),
  label: Schema.String.annotate({
    description: "The algorithm with what sizes it.",
    examples: ["RSA-2048", "ECDSA P-256", "X25519MLKEM768"],
  }),
  source: CryptoInventorySource,
  location: CryptoAssetLocation,
  algorithm: Schema.String,
  keySize: Schema.optionalKey(Schema.Int.annotate({ description: "Key size in bits." })),
  curve: Schema.optionalKey(Schema.String),
  usage: Schema.Literals(CRYPTO_USAGES),
  status: QuantumStatus,
  priority: CryptoPriority,
  confidence: Schema.Literals(CRYPTO_CONFIDENCES),
  ruleId: Schema.String.annotate({
    description: "What produced the asset.",
    examples: ["infrastructure.tls-policy", "endpoint.tls-key-exchange", "held-key.ssh-keys"],
  }),
  detail: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
  ).annotate({
    description:
      "What the source knows beyond the common fields: the provider's own word for a policy " +
      "(`value`), the groups it offers (`list`), a fingerprint, a `note`. Scalars only, and " +
      "never a key, a certificate or a secret.",
  }),
  dismissal: Schema.optionalKey(CryptoDismissal),
}).annotate({ identifier: "CryptoAsset" });

const CryptoStatusCounts = Schema.Struct({
  vulnerable: Schema.Int,
  hybrid: Schema.Int,
  pq: Schema.Int,
  "not-affected": Schema.Int,
  unknown: Schema.Int,
});

export const CryptoInventoryCounts = Schema.Struct({
  total: Schema.Int,
  byStatus: CryptoStatusCounts,
  byPriority: Schema.Struct({
    "1": Schema.Int,
    "2": Schema.Int,
    "3": Schema.Int,
    "4": Schema.Int,
  }),
  bySource: Schema.Struct({
    infrastructure: Schema.Int,
    endpoint: Schema.Int,
    "held-key": Schema.Int,
  }),
}).annotate({ identifier: "CryptoInventoryCounts" });

const DeadlineSource = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  published: Schema.String.annotate({ description: "ISO date, or year and month." }),
  url: Schema.String,
});

const CryptoDeadlineSet = Schema.Struct({
  source: DeadlineSource,
  scope: Schema.String.annotate({ description: "Who the dates bind." }),
  milestones: Schema.Array(Schema.Struct({ date: Schema.String, action: Schema.String })),
}).annotate({ identifier: "CryptoDeadlineSet" });

export const CryptoTimeline = Schema.Struct({
  nist: Schema.Struct({
    source: Schema.Struct({ ...DeadlineSource.fields, doi: Schema.String }),
    deprecatedAfter: Schema.Int,
    disallowedAfter: Schema.Int,
    milestones: Schema.Array(
      Schema.Struct({
        year: Schema.Int,
        action: Schema.Literals(["deprecated", "disallowed"]),
        scope: Schema.String,
      }),
    ),
  }).annotate({
    description:
      "NIST IR 8547 (final, 27 October 2026): quantum-vulnerable public-key cryptography is " +
      "deprecated after 2030 and disallowed after 2035, whatever the key size.",
  }),
  usFederal: CryptoDeadlineSet,
  cnsa: CryptoDeadlineSet,
}).annotate({
  identifier: "CryptoTimeline",
  description: "The published deadlines, each with the document it comes from.",
});

const CryptoEndpointStatus = Schema.Literals([
  "vulnerable",
  "unknown",
  "hybrid",
  "pq",
  "unreachable",
  "not-probed",
]).annotate({
  identifier: "CryptoEndpointStatus",
  description:
    "The key exchange the latest probe found. `unreachable`: the probe did not get through (a " +
    "private address, a refused connection, a timeout), which says nothing about the endpoint's " +
    "cryptography. `not-probed`: no probe has run yet.",
});

const CryptoEndpointStatusCounts = Schema.Struct({
  vulnerable: Schema.Int,
  unknown: Schema.Int,
  hybrid: Schema.Int,
  pq: Schema.Int,
  unreachable: Schema.Int,
  "not-probed": Schema.Int,
});

export const CryptoSummary = Schema.Struct({
  counts: CryptoInventoryCounts.annotateKey({
    description: "Live assets. Dismissed assets are counted in `dismissedCount` only.",
  }),
  dismissedCount: Schema.Int,
  endpoints: Schema.Struct({
    total: Schema.Int,
    byStatus: CryptoEndpointStatusCounts,
    discoveredOmitted: Schema.Int.annotate({
      description:
        "Discovered endpoints past the organization's cap, which are not kept or probed.",
    }),
  }),
  probingEnabled: Schema.Boolean,
  timeline: CryptoTimeline,
  generatedAt: IsoDateTime,
}).annotate({ identifier: "CryptoSummary" });

export const CryptoAssetList = Schema.Struct({
  assets: Schema.Array(CryptoAsset).annotate({
    description: "Most urgent first: priority, then status, then location. At most `limit`.",
  }),
  totalCount: Schema.Int.annotate({
    description: "How many assets match the filters, before `limit`.",
  }),
  counts: CryptoInventoryCounts.annotateKey({
    description: "Counts of the matching assets, before `limit`.",
  }),
  generatedAt: IsoDateTime,
}).annotate({ identifier: "CryptoAssetList" });

const CryptoAssetKey = Schema.String.annotate({
  description: "An asset's `key`, as the asset list returns it.",
}).check(pattern(CRYPTO_ASSET_KEY_PATTERN));

const CryptoDismissalCreate = Schema.Struct({
  assetKey: CryptoAssetKey,
  reason: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.annotate({
        description: "Why this asset is acceptable. Trimmed; an empty note is stored as none.",
      }).check(maxLength(CRYPTO_DISMISSAL_REASON_MAX_LENGTH)),
    ),
  ),
}).annotate({ identifier: "CryptoDismissalCreate" });

export const CryptoEndpointProbe = Schema.Struct({
  checkedAt: IsoDateTime,
  tlsVersion: Schema.NullOr(Schema.String),
  negotiatedGroup: Schema.NullOr(Schema.String).annotate({
    description: "The key exchange group an ordinary handshake negotiated, when it could be read.",
  }),
  hybridSupported: Schema.NullOr(Schema.Literals(["yes", "no", "unconfirmed"])).annotate({
    description:
      "Whether the server accepts a hybrid key exchange. `unconfirmed`: it answered with a " +
      "classical group in a way that does not rule a hybrid out. Null when the probe could not " +
      "test it.",
  }),
  pqOnlySupported: Schema.NullOr(Schema.Boolean),
  certificate: Schema.NullOr(
    Schema.Struct({
      algorithm: Schema.String,
      keySize: Schema.NullOr(Schema.Int),
      curve: Schema.NullOr(Schema.String),
    }),
  ).annotate({ description: "The leaf certificate's public key. The certificate is not kept." }),
  ssh: Schema.NullOr(
    Schema.Struct({
      banner: Schema.NullOr(Schema.String),
      kexAlgorithms: Schema.Array(Schema.String),
      hostKeyAlgorithms: Schema.Array(Schema.String),
    }),
  ),
  errorClass: Schema.NullOr(Schema.String).annotate({
    description: "Why the probe did not finish; null when it did.",
    examples: ["blocked-address", "refused", "timeout", "dns"],
  }),
}).annotate({ identifier: "CryptoEndpointProbe" });

export const CryptoEndpoint = Schema.Struct({
  id: Uuid,
  host: Schema.String,
  port: Schema.Int,
  protocol: CryptoProtocol,
  origin: Schema.Literals(["manual", "discovered"]).annotate({
    description:
      "`manual`: added by hand. `discovered`: read from a synced resource, or an SSH host the " +
      "organization already connects to.",
  }),
  enabled: Schema.Boolean.annotate({
    description: "A disabled endpoint is listed and never probed.",
  }),
  resource: Schema.NullOr(
    Schema.Struct({
      pluginId: Schema.String,
      accountId: Schema.String,
      resourceTypeId: Schema.String,
      resourceId: Schema.String,
      field: Schema.String,
      displayName: Schema.String,
      count: Schema.Int.annotate({
        description: "How many resources name this endpoint; this is the first of them.",
      }),
    }),
  ),
  createdAt: IsoDateTime,
  createdBy: Schema.NullOr(Schema.String),
  status: CryptoEndpointStatus,
  latestProbe: Schema.NullOr(CryptoEndpointProbe),
}).annotate({ identifier: "CryptoEndpoint" });

export const CryptoEndpointList = Schema.Struct({
  endpoints: Schema.Array(CryptoEndpoint),
  probingEnabled: Schema.Boolean,
  discoveredOmitted: Schema.Int,
  limits: Schema.Struct({
    manualPerOrganization: Schema.Int,
    discoveredPerOrganization: Schema.Int,
    probeIntervalHours: Schema.Int,
    probeNowCooldownSeconds: Schema.Int,
  }),
}).annotate({ identifier: "CryptoEndpointList" });

const EndpointHost = Schema.String.annotate({
  description: "A hostname, `host:port`, or an `https://` URL (only its host and port are kept).",
  examples: ["api.example.com", "bastion.example.com:2222"],
}).check(maxLength(2048));

const EndpointPort = Schema.Int.annotate({
  description: "Defaults to 443 for `tls` and 22 for `ssh`. A port in `host` wins.",
}).check(Schema.isBetween({ minimum: 1, maximum: 65535 }));

const CryptoEndpointCreate = Schema.Struct({
  host: EndpointHost,
  port: Schema.optionalKey(EndpointPort),
  protocol: Schema.optionalKey(CryptoProtocol),
}).annotate({ identifier: "CryptoEndpointCreate" });

const CryptoEndpointUpdate = Schema.Struct({
  host: Schema.optionalKey(EndpointHost),
  port: Schema.optionalKey(EndpointPort),
  protocol: Schema.optionalKey(CryptoProtocol),
  enabled: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "CryptoEndpointUpdate" });

const NewClassicalSeverity = Schema.Literals(CRYPTO_NEW_CLASSICAL_SEVERITIES).annotate({
  description:
    "How severe RSA or elliptic-curve cryptography a change introduces is in a review, unless a " +
    "repository says otherwise.",
});

export const CryptoSettings = Schema.Struct({
  probingEnabled: Schema.Boolean.annotate({
    description: "Whether endpoints are probed at all, on schedule or by hand.",
  }),
  defaultNewClassicalSeverity: NewClassicalSeverity,
}).annotate({ identifier: "CryptoSettings" });

const CryptoSettingsUpdate = Schema.Struct({
  probingEnabled: Schema.optionalKey(Schema.Boolean),
  defaultNewClassicalSeverity: Schema.optionalKey(NewClassicalSeverity),
}).annotate({ identifier: "CryptoSettingsUpdate" });

export const CryptoForgeLink = Schema.Struct({
  connected: Schema.Boolean.annotate({
    description: "Whether the organization has a namespace on git.infrawrench.com.",
  }),
  url: Schema.NullOr(Schema.String).annotate({
    description:
      "The namespace's Cryptography page on the forge. Null when not connected, or when the " +
      "caller lacks `git:read`.",
  }),
}).annotate({ identifier: "CryptoForgeLink" });

const EndpointParams = { orgId: OrgId, endpointId: Uuid } as const;

const CryptoCbom = Schema.String.pipe(
  HttpApiSchema.asText({ contentType: "application/vnd.cyclonedx+json" }),
);

export class CryptoGroup extends HttpApiGroup.make("crypto")
  .add(
    HttpApiEndpoint.get("summary", "/", {
      params: OrgParams,
      success: CryptoSummary,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "Summarize the cryptography inventory")
      .annotate(
        OpenApi.Description,
        "Counts of the organization's public-key cryptography by quantum status, priority and " +
          "source, the state of its endpoints, and the published deadlines with their sources. " +
          "Computed from already-synced resource state, the keys Infrawrench holds and the latest " +
          "endpoint probes; no provider API calls are made. `unknown` is its own bucket and is " +
          "never folded into another.",
      )
      .annotate(SuccessDescription, "The inventory's counts and the timeline"),
    HttpApiEndpoint.get("assets", "/assets", {
      params: OrgParams,
      query: {
        source: Schema.optionalKey(CryptoInventorySource),
        status: Schema.optionalKey(QuantumStatus),
        priority: Schema.optionalKey(
          Schema.Literals(["1", "2", "3", "4"]).annotate({ description: "Only this priority." }),
        ),
        accountId: Schema.optionalKey(
          Schema.String.annotate({
            description: "Only assets on this account's resources.",
          }),
        ),
        dismissed: Schema.optionalKey(
          Schema.Literals(["true", "false"]).annotate({
            description: "`true` lists the dismissed assets in place of the live ones.",
          }),
        ),
        limit: Schema.optionalKey(
          Schema.NumberFromString.check(
            Schema.isInt(),
            Schema.isBetween({ minimum: 1, maximum: 5000 }),
          ).annotate({ description: "How many assets to return. Defaults to 1000." }),
        ),
      },
      success: CryptoAssetList,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "List cryptography assets")
      .annotate(
        OpenApi.Description,
        "Every place the inventory found public-key cryptography, most urgent first. Each asset " +
          "names its source and is never merged with another source's. Assets the organization " +
          "dismissed are left out unless `dismissed=true`, which lists those instead, each with " +
          "its dismissal. SSH keys the organization holds are included only for a caller with " +
          "`ssh-keys:read`.",
      )
      .annotate(SuccessDescription, "Matching assets, most urgent first"),
    HttpApiEndpoint.post("dismiss", "/dismissals", {
      params: OrgParams,
      payload: CryptoDismissalCreate,
      success: CryptoDismissal,
      error: BadRequest,
    })
      .annotate(RequiredPermission, "resources:write")
      .annotate(OpenApi.Summary, "Dismiss a cryptography asset")
      .annotate(
        OpenApi.Description,
        "Accept an asset. It leaves the list and the counts, keeps being computed, and is " +
          "reported under `dismissed=true` for as long as it exists. Idempotent: dismissing an " +
          "already-dismissed asset rewrites the note and the author. Audit-logged.",
      )
      .annotate(SuccessDescription, "The recorded dismissal"),
    HttpApiEndpoint.delete("restore", "/dismissals", {
      params: OrgParams,
      query: { assetKey: CryptoAssetKey },
      success: HttpApiSchema.NoContent,
      error: [BadRequest, NotFound],
    })
      .annotate(RequiredPermission, "resources:write")
      .annotate(OpenApi.Summary, "Restore a dismissed cryptography asset")
      .annotate(OpenApi.Description, "Undo a dismissal, putting the asset back on the list.")
      .annotate(SuccessDescription, "The dismissal was removed"),
    HttpApiEndpoint.get("endpoints", "/endpoints", {
      params: OrgParams,
      success: CryptoEndpointList,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "List probed endpoints")
      .annotate(
        OpenApi.Description,
        "The endpoints probes go to, each with what its latest probe saw. Only the " +
          "organization's own: hostnames its synced resources expose, SSH hosts it already " +
          "connects to, and endpoints an admin added.",
      )
      .annotate(SuccessDescription, "The organization's endpoints"),
    HttpApiEndpoint.post("createEndpoint", "/endpoints", {
      params: OrgParams,
      payload: CryptoEndpointCreate,
      success: CryptoEndpoint.pipe(HttpApiSchema.status(201)),
      error: [BadRequest, Conflict],
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Add an endpoint to probe")
      .annotate(
        OpenApi.Description,
        "Add one of the organization's own endpoints by hand. Probes connect only to public " +
          "addresses, checked on the address actually connected to, send no credentials and read " +
          "nothing past the handshake. An endpoint discovery already found becomes a manual one. " +
          "Audit-logged.",
      )
      .annotate(SuccessDescription, "The added endpoint"),
    HttpApiEndpoint.put("updateEndpoint", "/endpoints/:endpointId", {
      params: EndpointParams,
      payload: CryptoEndpointUpdate,
      success: CryptoEndpoint,
      error: [BadRequest, NotFound, Conflict],
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Edit or turn off an endpoint")
      .annotate(
        OpenApi.Description,
        "A manual endpoint can be pointed at another host, port or protocol, which drops what " +
          "was seen at the old one. A discovered endpoint can only be turned on or off. " +
          "Audit-logged.",
      )
      .annotate(SuccessDescription, "The updated endpoint"),
    HttpApiEndpoint.delete("deleteEndpoint", "/endpoints/:endpointId", {
      params: EndpointParams,
      success: HttpApiSchema.NoContent,
      error: [NotFound, Conflict],
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Remove a manual endpoint")
      .annotate(
        OpenApi.Description,
        "Remove an endpoint added by hand, with its probes. A discovered endpoint answers 409: " +
          "the next discovery would find it again, so turn it off instead. Audit-logged.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.post("probeEndpoint", "/endpoints/:endpointId/probe", {
      params: EndpointParams,
      success: CryptoEndpoint,
      error: [NotFound, Conflict],
    })
      .annotate(RequiredPermission, "resources:write")
      .annotate(OpenApi.Summary, "Probe an endpoint now")
      .annotate(
        OpenApi.Description,
        "Run the TLS or SSH handshake against one listed endpoint and return it with what the " +
          "probe saw. A probe that does not get through is a result with an `errorClass`, not an " +
          "error. Answers 409 while probing is off, for a disabled endpoint, and within a minute " +
          "of the endpoint's last probe.",
      )
      .annotate(SuccessDescription, "The endpoint with its new probe"),
    HttpApiEndpoint.get("getSettings", "/settings", {
      params: OrgParams,
      success: CryptoSettings,
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Get the quantum readiness settings")
      .annotate(
        OpenApi.Description,
        "An organization that never saved reads the shipped defaults: probing on, newly " +
          "introduced classical cryptography a `should-fix`.",
      )
      .annotate(SuccessDescription, "Quantum readiness settings"),
    HttpApiEndpoint.put("updateSettings", "/settings", {
      params: OrgParams,
      payload: CryptoSettingsUpdate,
      success: CryptoSettings,
      error: BadRequest,
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Update the quantum readiness settings")
      .annotate(
        OpenApi.Description,
        "Turning probing off stops scheduled probes and refuses probes asked for by hand. What " +
          "earlier probes saw stays in the inventory. Audit-logged.",
      )
      .annotate(SuccessDescription, "The updated settings"),
    HttpApiEndpoint.get("cbom", "/cbom", {
      params: OrgParams,
      success: CryptoCbom,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "Export the inventory as a CycloneDX CBOM")
      .annotate(
        OpenApi.Description,
        "The inventory as a CycloneDX 1.7 cryptography bill of materials. Every asset is in it, " +
          "dismissed ones included: a dismissal is the organization's decision about an asset, " +
          "not a statement that it is gone. What the scanner found in listed GitHub repositories " +
          "is in it too, each file named `github.com/<owner>/<name>/<path>`; past 50,000 of those " +
          "the rest are left out and the `X-Infrawrench-Code-Assets-Omitted` response header says " +
          "how many. No key, certificate or secret is in the document.",
      )
      .annotate(SuccessDescription, "A CycloneDX CBOM document"),
    HttpApiEndpoint.get("forge", "/forge", {
      params: OrgParams,
      success: CryptoForgeLink,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "Link to the code inventory on git.infrawrench.com")
      .annotate(
        OpenApi.Description,
        "Where the organization's repositories' cryptography inventory is shown: its namespace's " +
          "Cryptography page on git.infrawrench.com. A link only. The forge decides who reads " +
          "each repository, so this API never counts or lists what is behind it.",
      )
      .annotate(SuccessDescription, "The forge link"),
  )
  .prefix("/api/org/:orgId/crypto")
  .middleware(OrgAuth)
  .annotate(OpenApi.Title, "Quantum readiness") {}

// --- GitHub repositories: `/api/org/:orgId/crypto/code` ---

const CryptoAssetCounts = Schema.Struct({
  total: Schema.Int,
  byStatus: CryptoStatusCounts,
  byPriority: Schema.Struct({
    "1": Schema.Int,
    "2": Schema.Int,
    "3": Schema.Int,
    "4": Schema.Int,
  }),
}).annotate({ identifier: "CryptoAssetCounts" });

export const CodeCryptoScan = Schema.Struct({
  id: Uuid,
  commitSha: Schema.String.annotate({ description: "The commit that was scanned." }),
  branch: Schema.String,
  scannerVersion: Schema.String.annotate({
    description: "The scanner's version. A repository is scanned again when it changes.",
  }),
  status: Schema.Literals(CODE_CRYPTO_SCAN_STATUSES),
  trigger: Schema.Literals(CODE_CRYPTO_SCAN_TRIGGERS).annotate({
    description:
      "`push`: the default branch moved or the scanner changed. `manual`: somebody asked.",
  }),
  filesScanned: Schema.Int,
  assetsCount: Schema.Int,
  capsHit: Schema.Array(Schema.String).annotate({
    description:
      "The caps the scan ran into, so a capped scan never reads as a complete one: " +
      "`file-count`, `file-size`, `total-bytes`, `assets-per-file`, `tree` (GitHub truncated " +
      "the tree listing) and `assets` (more were found than a scan keeps). Empty when the scan " +
      "read everything.",
  }),
  skippedCounts: Schema.Record(Schema.String, Schema.Int).annotate({
    description:
      "Every file left out, by reason: `unsupported`, `excluded-directory`, `lockfile`, " +
      "`too-large`, `binary`, `generated`, `asset-cap`, `file-cap`, `total-bytes-cap`, `unread`.",
  }),
  error: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
}).annotate({ identifier: "CodeCryptoScan" });

export const CodeCryptoRepository = Schema.Struct({
  id: Uuid,
  installationId: Schema.Int.annotate({
    description: "The GitHub App installation the repository is read through.",
  }),
  repo: Schema.String.annotate({ description: "`owner/name`.", examples: ["acme/api"] }),
  enabled: Schema.Boolean.annotate({
    description: "A repository that is off stays listed, keeps its last scan and is not rescanned.",
  }),
  defaultBranch: Schema.NullOr(Schema.String),
  counts: CryptoAssetCounts.annotateKey({
    description: "Live assets of the newest finished scan. Dismissed assets are not in it.",
  }),
  dismissedCount: Schema.Int,
  leakedPrivateKeys: Schema.Int.annotate({
    description:
      "Private keys committed to the repository, among the live assets. Each is recorded by " +
      "type and place only.",
  }),
  lastScan: Schema.NullOr(CodeCryptoScan).annotate({
    description: "The newest finished scan, which the counts are of. Null before the first.",
  }),
  runningScan: Schema.NullOr(CodeCryptoScan),
  scanRequestedAt: Schema.NullOr(IsoDateTime).annotate({
    description: "Set between a scan being asked for and the scanner starting it.",
  }),
  lastError: Schema.NullOr(Schema.String).annotate({
    description: "Why the last look at the repository, or its last scan, failed.",
  }),
  createdAt: IsoDateTime,
}).annotate({ identifier: "CodeCryptoRepository" });

export const CodeCryptoRepositoryList = Schema.Struct({
  appConfigured: Schema.Boolean.annotate({
    description: "Whether this server has a GitHub App. Without one nothing is scanned.",
  }),
  repositories: Schema.Array(CodeCryptoRepository),
  limits: Schema.Struct({
    maxRepositories: Schema.Int,
    scanNowCooldownSeconds: Schema.Int,
  }),
}).annotate({ identifier: "CodeCryptoRepositoryList" });

const CodeCryptoRepositoryCreate = Schema.Struct({
  installationId: Schema.Int.annotate({
    description: "One of the organization's connected GitHub App installations.",
  }),
  repo: Schema.String.annotate({ description: "`owner/name`." }).check(maxLength(201)),
}).annotate({ identifier: "CodeCryptoRepositoryCreate" });

const CodeCryptoRepositoryUpdate = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "CodeCryptoRepositoryUpdate" });

export const CodeCryptoAsset = Schema.Struct({
  key: Schema.String.annotate({
    description:
      "The asset's stable identity, which a dismissal is recorded against: the file, the rule, " +
      "the algorithm and the matched call, not the line, so code moving above it leaves it the " +
      "same asset.",
  }),
  label: Schema.String.annotate({ examples: ["RSA-2048", "ECDSA P-256"] }),
  source: Schema.Literal("static").annotate({
    description: "Found by static analysis. A model's assessment is never mixed in.",
  }),
  repositoryId: Uuid,
  repo: Schema.String,
  commitSha: Schema.String,
  url: Schema.String.annotate({ description: "The file at that commit on GitHub, at the line." }),
  location: Schema.Struct({
    kind: Schema.Literal("file"),
    path: Schema.String,
    line: Schema.Int,
    column: Schema.Int,
  }),
  algorithm: Schema.String,
  keySize: Schema.optionalKey(Schema.Int),
  curve: Schema.optionalKey(Schema.String),
  usage: Schema.Literals(CRYPTO_USAGES),
  status: QuantumStatus,
  priority: CryptoPriority,
  confidence: Schema.Literals(CRYPTO_CONFIDENCES),
  ruleId: Schema.String.annotate({ description: "The scanner rule that matched." }),
  detail: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
  ).annotate({
    description:
      "What the scanner knows beyond the common fields: the matched call (`match`, at most 200 " +
      "characters), the language, `leakedPrivateKey` for a committed private key. Never a key " +
      "and never more of the file than the match.",
  }),
  dismissal: Schema.optionalKey(CryptoDismissal),
}).annotate({ identifier: "CodeCryptoAsset" });

export const CodeCryptoAssetList = Schema.Struct({
  assets: Schema.Array(CodeCryptoAsset).annotate({
    description: "Most urgent first: priority, then status, then place. At most `limit`.",
  }),
  totalCount: Schema.Int,
  counts: CryptoAssetCounts,
  generatedAt: IsoDateTime,
}).annotate({ identifier: "CodeCryptoAssetList" });

const CodeCryptoDismissalCreate = Schema.Struct({
  repositoryId: Uuid,
  assetKey: CryptoAssetKey,
  reason: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(maxLength(CRYPTO_DISMISSAL_REASON_MAX_LENGTH))),
  ),
}).annotate({ identifier: "CodeCryptoDismissalCreate" });

export const CodeCryptoSettings = Schema.Struct({
  prCheckEnabled: Schema.Boolean.annotate({
    description:
      "Whether pull request checks carry the cryptography section: annotations for the RSA and " +
      "elliptic-curve cryptography a pull request introduces, at `defaultNewClassicalSeverity`.",
  }),
}).annotate({ identifier: "CodeCryptoSettings" });

const CodeCryptoSettingsUpdate = Schema.Struct({
  prCheckEnabled: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "CodeCryptoSettingsUpdate" });

const CodeRepositoryParams = { orgId: OrgId, repositoryId: Uuid } as const;

export class CryptoCodeGroup extends HttpApiGroup.make("cryptoCode")
  .add(
    HttpApiEndpoint.get("listRepositories", "/repositories", {
      params: OrgParams,
      success: CodeCryptoRepositoryList,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "List scanned GitHub repositories")
      .annotate(
        OpenApi.Description,
        "The GitHub repositories the organization listed for cryptography scanning, each with " +
          "the counts of its newest finished scan and that scan's caps and skipped files. A scan " +
          "reads the default branch through the organization's GitHub App installation with " +
          "static analysis only; nothing from a repository is run and no file content is stored.",
      )
      .annotate(SuccessDescription, "The listed repositories"),
    HttpApiEndpoint.post("createRepository", "/repositories", {
      params: OrgParams,
      payload: CodeCryptoRepositoryCreate,
      success: CodeCryptoRepository.pipe(HttpApiSchema.status(201)),
      error: [BadRequest, Conflict],
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "List a GitHub repository for scanning")
      .annotate(
        OpenApi.Description,
        "The installation has to be one the organization connected. The first scan is asked for " +
          "at once. Answers 409 for a repository already on the list. Audit-logged.",
      )
      .annotate(SuccessDescription, "The listed repository"),
    HttpApiEndpoint.put("updateRepository", "/repositories/:repositoryId", {
      params: CodeRepositoryParams,
      payload: CodeCryptoRepositoryUpdate,
      success: CodeCryptoRepository,
      error: [BadRequest, NotFound],
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Turn scanning of a repository on or off")
      .annotate(SuccessDescription, "The updated repository"),
    HttpApiEndpoint.delete("deleteRepository", "/repositories/:repositoryId", {
      params: CodeRepositoryParams,
      success: HttpApiSchema.NoContent,
      error: NotFound,
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Take a repository off the list")
      .annotate(
        OpenApi.Description,
        "Removes the repository with its scans. Its dismissals are kept by the repository's " +
          "name, so they apply again if it is listed again. Audit-logged.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.post("scanRepository", "/repositories/:repositoryId/scan", {
      params: CodeRepositoryParams,
      success: CodeCryptoRepository.pipe(HttpApiSchema.status(202)),
      error: [NotFound, Conflict],
    })
      .annotate(RequiredPermission, "resources:write")
      .annotate(OpenApi.Summary, "Scan a repository now")
      .annotate(
        OpenApi.Description,
        "Asks for a scan of the default branch's head. The scan is queued, not run by this " +
          "request: the scanner starts it within a minute, and the repository's `runningScan` " +
          "and `lastScan` say how it went. Answers 409 for a repository that is off, while a " +
          "scan is already waiting or running, and within a minute of its last scan.",
      )
      .annotate(SuccessDescription, "The repository, with the scan asked for"),
    HttpApiEndpoint.get("listAssets", "/assets", {
      params: OrgParams,
      query: {
        repositoryId: Schema.optionalKey(Uuid),
        status: Schema.optionalKey(QuantumStatus),
        priority: Schema.optionalKey(Schema.Literals(["1", "2", "3", "4"])),
        usage: Schema.optionalKey(Schema.Literals(CRYPTO_USAGES)),
        path: Schema.optionalKey(
          Schema.String.annotate({ description: "Only files whose path starts with this." }).check(
            maxLength(1024),
          ),
        ),
        dismissed: Schema.optionalKey(
          Schema.Literals(["true", "false"]).annotate({
            description: "`true` lists the dismissed assets in place of the live ones.",
          }),
        ),
        limit: Schema.optionalKey(
          Schema.NumberFromString.check(
            Schema.isInt(),
            Schema.isBetween({ minimum: 1, maximum: 5000 }),
          ).annotate({ description: "How many assets to return. Defaults to 1000." }),
        ),
      },
      success: CodeCryptoAssetList,
    })
      .annotate(RequiredPermission, "resources:read")
      .annotate(OpenApi.Summary, "List cryptography found in GitHub repositories")
      .annotate(
        OpenApi.Description,
        "The assets of each listed repository's newest finished scan, most urgent first. Every " +
          "one is a static finding. A committed private key is listed by its type and its place, " +
          "with `detail.leakedPrivateKey`; nothing of the key is stored.",
      )
      .annotate(SuccessDescription, "Matching assets, most urgent first"),
    HttpApiEndpoint.post("dismissAsset", "/dismissals", {
      params: OrgParams,
      payload: CodeCryptoDismissalCreate,
      success: CryptoDismissal,
      error: [BadRequest, NotFound],
    })
      .annotate(RequiredPermission, "resources:write")
      .annotate(OpenApi.Summary, "Dismiss a code asset")
      .annotate(
        OpenApi.Description,
        "Accept an asset in a repository. It leaves the list and the counts and stays dismissed " +
          "through later scans. Idempotent. Audit-logged.",
      )
      .annotate(SuccessDescription, "The recorded dismissal"),
    HttpApiEndpoint.delete("restoreAsset", "/dismissals", {
      params: OrgParams,
      query: { repositoryId: Uuid, assetKey: CryptoAssetKey },
      success: HttpApiSchema.NoContent,
      error: [BadRequest, NotFound],
    })
      .annotate(RequiredPermission, "resources:write")
      .annotate(OpenApi.Summary, "Restore a dismissed code asset")
      .annotate(SuccessDescription, "The dismissal was removed"),
    HttpApiEndpoint.get("getCodeSettings", "/settings", {
      params: OrgParams,
      success: CodeCryptoSettings,
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Get the code scanning settings")
      .annotate(SuccessDescription, "Code scanning settings"),
    HttpApiEndpoint.put("updateCodeSettings", "/settings", {
      params: OrgParams,
      payload: CodeCryptoSettingsUpdate,
      success: CodeCryptoSettings,
      error: BadRequest,
    })
      .annotate(RequiredPermission, "org:settings:write")
      .annotate(OpenApi.Summary, "Update the code scanning settings")
      .annotate(OpenApi.Description, "Audit-logged.")
      .annotate(SuccessDescription, "The updated settings"),
  )
  .prefix("/api/org/:orgId/crypto/code")
  .middleware(OrgAuth)
  .annotate(OpenApi.Title, "Quantum readiness: GitHub repositories") {}

export class CryptoApi extends withApiDefaults(
  HttpApi.make("crypto").add(CryptoGroup).add(CryptoCodeGroup),
) {}
