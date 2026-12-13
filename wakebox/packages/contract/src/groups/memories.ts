import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WakeboxAuth } from "../http/auth";
import { BadRequest, Forbidden, NotFound, UnprocessableEntity } from "../http/errors";
import { MemoryScopeSchema, OkResponse } from "../schemas/common";
import {
  AppendMemoryPayloadSchema,
  BatchMemoriesPayloadSchema,
  MemoryRecordSchema,
  SearchMemoriesPayloadSchema,
  UpdateMemoryPayloadSchema,
  UpsertGlobalMemoryPayloadSchema,
  UpsertMachineMemoryPayloadSchema,
} from "../schemas/memories";

const MemoryListQuery = {
  scope: Schema.optional(MemoryScopeSchema),
  namespace: Schema.optional(Schema.String),
  tag: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.String),
  q: Schema.optional(Schema.String),
};

export class MemoriesGroup extends HttpApiGroup.make("memories")
  .add(
    // Machine-scoped memories
    HttpApiEndpoint.get("listMachineMemories", "/machines/:id/memories", {
      params: { id: Schema.String },
      query: MemoryListQuery,
      success: Schema.Struct({ memories: Schema.Array(MemoryRecordSchema) }),
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "List visible centralized memories for a machine without waking it",
    ),
    HttpApiEndpoint.post("upsertMachineMemory", "/machines/:id/memories", {
      params: { id: Schema.String },
      payload: UpsertMachineMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Add or keyed-upsert a memory visible to a machine"),
    HttpApiEndpoint.get("getMachineMemory", "/machines/:id/memories/:memoryId", {
      params: { id: Schema.String, memoryId: Schema.String },
      success: MemoryRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Inspect one machine-visible memory"),
    HttpApiEndpoint.patch("updateMachineMemory", "/machines/:id/memories/:memoryId", {
      params: { id: Schema.String, memoryId: Schema.String },
      payload: UpdateMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Edit a memory in place"),
    HttpApiEndpoint.delete("deleteMachineMemory", "/machines/:id/memories/:memoryId", {
      params: { id: Schema.String, memoryId: Schema.String },
      success: OkResponse,
      error: [Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Delete a machine-visible memory"),
    HttpApiEndpoint.post("appendMachineMemory", "/machines/:id/memories/:memoryId/append", {
      params: { id: Schema.String, memoryId: Schema.String },
      payload: AppendMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Race-free append to an existing memory"),
    HttpApiEndpoint.post("searchMachineMemories", "/machines/:id/memories/search", {
      params: { id: Schema.String },
      payload: SearchMemoriesPayloadSchema,
      success: Schema.Struct({ memories: Schema.Array(MemoryRecordSchema) }),
      error: [BadRequest, NotFound],
    }).annotate(
      OpenApi.Summary,
      "Hybrid full-text and optional semantic search over machine-visible memories",
    ),

    // Global org / end_user / machine memories
    HttpApiEndpoint.get("listMemories", "/memories", {
      query: { ...MemoryListQuery, endUserId: Schema.optional(Schema.String) },
      success: Schema.Struct({ memories: Schema.Array(MemoryRecordSchema) }),
    }).annotate(
      OpenApi.Summary,
      "List centralized memories across org, end_user, and machine scopes",
    ),
    HttpApiEndpoint.post("upsertMemory", "/memories", {
      payload: UpsertGlobalMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Add or keyed-upsert a global org/end_user/machine memory"),
    HttpApiEndpoint.post("batchUpsertMemories", "/memories/batch", {
      payload: BatchMemoriesPayloadSchema,
      success: Schema.Struct({ count: Schema.Number, memories: Schema.Array(MemoryRecordSchema) }),
      error: [BadRequest, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Bulk seed or upsert memories"),
    HttpApiEndpoint.delete("eraseEndUserMemories", "/memories", {
      query: { endUserId: Schema.String },
      success: Schema.Struct({ ok: Schema.Literal(true), deletedCount: Schema.Number }),
      error: [BadRequest],
    }).annotate(OpenApi.Summary, "One-call GDPR erasure of all memories for an endUserId"),
    HttpApiEndpoint.get("getMemory", "/memories/:memoryId", {
      params: { memoryId: Schema.String },
      success: MemoryRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Inspect one memory by ID"),
    HttpApiEndpoint.patch("updateMemory", "/memories/:memoryId", {
      params: { memoryId: Schema.String },
      payload: UpdateMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Edit one memory by ID"),
    HttpApiEndpoint.delete("deleteMemory", "/memories/:memoryId", {
      params: { memoryId: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete one memory by ID"),
    HttpApiEndpoint.post("appendMemory", "/memories/:memoryId/append", {
      params: { memoryId: Schema.String },
      payload: AppendMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Race-free append to one memory by ID"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "Centralized Memories") {}
