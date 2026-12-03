/**
 * Local-mode quantum readiness: the cloud's cryptography inventory over this
 * machine's SQLite workspace, and accepting (or un-accepting) an asset there
 * (see `electron/local-crypto.ts`). Infrastructure and held keys only; there
 * are no endpoints or probes in local mode.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { CryptoAssetRow, CryptoDismissal } from "@infrawrench/client-core";
import { exact } from "../exact";
import { LocalWorkspaceError } from "../errors";

const CryptoProtocol = Schema.Literals(["tls", "ssh"]);

const CryptoAssetLocation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: Schema.String,
    line: Schema.Int,
    column: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("resource"),
    pluginId: Schema.String,
    accountId: Schema.String,
    resourceTypeId: Schema.String,
    resourceId: Schema.String,
    field: Schema.optionalKey(Schema.String),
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
    store: Schema.String,
    id: Schema.String,
    label: Schema.optionalKey(Schema.String),
  }),
]);

const CryptoDismissal = exact<CryptoDismissal>()(
  Schema.Struct({
    assetKey: Schema.String,
    dismissedAt: Schema.String,
    dismissedBy: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  }),
);

/**
 * `exact` holds the row to the contract everywhere but `detail`, whose
 * contract type names optional keys over an index signature, which no schema
 * record states; the record here is what the API sends for it (scalars only).
 */
const CryptoAssetRow = exact<Omit<CryptoAssetRow, "detail">>()(
  Schema.Struct({
    key: Schema.String,
    label: Schema.String,
    source: Schema.Literals([
      "static",
      "ai",
      "infrastructure",
      "endpoint",
      "held-key",
      "code-scanning",
    ]),
    location: CryptoAssetLocation,
    algorithm: Schema.String,
    keySize: Schema.optionalKey(Schema.Int),
    curve: Schema.optionalKey(Schema.String),
    usage: Schema.Literals([
      "key-exchange",
      "encryption",
      "signature",
      "certificate",
      "stored-key",
      "ssh-host-key",
      "ssh-user-key",
      "library",
    ]),
    status: Schema.Literals(["vulnerable", "hybrid", "pq", "not-affected", "unknown"]),
    priority: Schema.Literals([1, 2, 3, 4]),
    confidence: Schema.Literals(["confirmed", "likely", "possible"]),
    ruleId: Schema.String,
    dismissal: Schema.optionalKey(CryptoDismissal),
  }),
);

const CryptoAssetDetail = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
);

export const LocalCryptoInventory = Schema.Struct({
  assets: Schema.mutable(
    Schema.Array(Schema.Struct({ ...CryptoAssetRow.fields, detail: CryptoAssetDetail })),
  ),
  generatedAt: Schema.String,
});

export class LocalCryptoRpcs extends RpcGroup.make(
  /** Every asset of the workspace, dismissed ones carrying their `dismissal`. */
  Rpc.make("LocalCryptoInventory", { success: LocalCryptoInventory, error: LocalWorkspaceError }),
  /** Accept an asset, or rewrite its note; answers the note as stored. */
  Rpc.make("LocalCryptoDismiss", {
    payload: { assetKey: Schema.String, reason: Schema.String },
    success: Schema.NullOr(Schema.String),
    error: LocalWorkspaceError,
  }),
  /** Undo a dismissal; answers whether there was one. */
  Rpc.make("LocalCryptoRestore", {
    payload: { assetKey: Schema.String },
    success: Schema.Boolean,
    error: LocalWorkspaceError,
  }),
) {}
