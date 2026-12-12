import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WaitboxAuth } from "../http/auth";
import { BadRequest, Forbidden, NotFound, UnprocessableEntity } from "../http/errors";
import { MemoryScopeSchema, OkResponse } from "../schemas/common";
import {
  AppendMemoryPayloadSchema,
  BatchMemoriesPayloadSchema,
  MemoryRecordSchema,
  SearchMemoriesPayloadSchema,
  UpdateMemoryPayloadSchema,
  UpsertAgentMemoryPayloadSchema,
  UpsertGlobalMemoryPayloadSchema,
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
    // Agent-scoped memories
    HttpApiEndpoint.get("listAgentMemories", "/agents/:id/memories", {
      params: { id: Schema.String },
      query: MemoryListQuery,
      success: Schema.Struct({ memories: Schema.Array(MemoryRecordSchema) }),
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "List visible centralized memories for an agent without waking it",
    ),
    HttpApiEndpoint.post("upsertAgentMemory", "/agents/:id/memories", {
      params: { id: Schema.String },
      payload: UpsertAgentMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Add or keyed-upsert a memory visible to an agent"),
    HttpApiEndpoint.get("getAgentMemory", "/agents/:id/memories/:memoryId", {
      params: { id: Schema.String, memoryId: Schema.String },
      success: MemoryRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Inspect one agent-visible memory"),
    HttpApiEndpoint.patch("updateAgentMemory", "/agents/:id/memories/:memoryId", {
      params: { id: Schema.String, memoryId: Schema.String },
      payload: UpdateMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Edit a memory in place"),
    HttpApiEndpoint.delete("deleteAgentMemory", "/agents/:id/memories/:memoryId", {
      params: { id: Schema.String, memoryId: Schema.String },
      success: OkResponse,
      error: [Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Delete an agent-visible memory"),
    HttpApiEndpoint.post("appendAgentMemory", "/agents/:id/memories/:memoryId/append", {
      params: { id: Schema.String, memoryId: Schema.String },
      payload: AppendMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Race-free append to an existing memory"),
    HttpApiEndpoint.post("searchAgentMemories", "/agents/:id/memories/search", {
      params: { id: Schema.String },
      payload: SearchMemoriesPayloadSchema,
      success: Schema.Struct({ memories: Schema.Array(MemoryRecordSchema) }),
      error: [BadRequest, NotFound],
    }).annotate(
      OpenApi.Summary,
      "Hybrid full-text and optional semantic search over agent-visible memories",
    ),

    // Global org / end_user / agent memories
    HttpApiEndpoint.get("listMemories", "/memories", {
      query: { ...MemoryListQuery, endUserId: Schema.optional(Schema.String) },
      success: Schema.Struct({ memories: Schema.Array(MemoryRecordSchema) }),
    }).annotate(
      OpenApi.Summary,
      "List centralized memories across org, end_user, and agent scopes",
    ),
    HttpApiEndpoint.post("upsertMemory", "/memories", {
      payload: UpsertGlobalMemoryPayloadSchema,
      success: MemoryRecordSchema,
      error: [BadRequest, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Add or keyed-upsert a global org/end_user/agent memory"),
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
  .middleware(WaitboxAuth)
  .annotate(OpenApi.Title, "Centralized Memories") {}
