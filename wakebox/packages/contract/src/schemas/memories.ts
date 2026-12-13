import { Schema } from "effect";
import { MemoryScopeSchema } from "./common";

export const MemoryRecordSchema = Schema.Struct({
  id: Schema.String,
  orgId: Schema.String,
  scope: MemoryScopeSchema,
  machineId: Schema.NullOr(Schema.String),
  endUserId: Schema.NullOr(Schema.String),
  namespace: Schema.String,
  key: Schema.NullOr(Schema.String),
  content: Schema.String,
  tags: Schema.Array(Schema.String),
  pinned: Schema.Boolean,
  locked: Schema.Boolean,
  origin: Schema.Literals(["customer", "machine"]),
  expiresAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const UpsertMachineMemoryPayloadSchema = Schema.Struct({
  key: Schema.optional(Schema.String),
  scope: Schema.optional(MemoryScopeSchema),
  endUserId: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  content: Schema.String,
  tags: Schema.optional(Schema.Array(Schema.String)),
  pinned: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
  ttlSeconds: Schema.optional(Schema.Number),
});

export const UpsertGlobalMemoryPayloadSchema = Schema.Struct({
  scope: MemoryScopeSchema,
  machineId: Schema.optional(Schema.String),
  endUserId: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  content: Schema.String,
  tags: Schema.optional(Schema.Array(Schema.String)),
  pinned: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
  ttlSeconds: Schema.optional(Schema.Number),
});

export const UpdateMemoryPayloadSchema = Schema.Struct({
  content: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  pinned: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
  ttlSeconds: Schema.optional(Schema.NullOr(Schema.Number)),
});

export const AppendMemoryPayloadSchema = Schema.Struct({
  text: Schema.String,
  separator: Schema.optional(Schema.String),
});

export const SearchMemoriesPayloadSchema = Schema.Struct({
  query: Schema.String,
  scope: Schema.optional(MemoryScopeSchema),
  namespace: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  limit: Schema.optional(Schema.Number),
});

export const BatchMemoriesPayloadSchema = Schema.Struct({
  items: Schema.Array(UpsertGlobalMemoryPayloadSchema),
});
