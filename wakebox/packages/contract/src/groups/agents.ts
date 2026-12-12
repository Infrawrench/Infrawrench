import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WakeboxAuth } from "../http/auth";
import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  PaymentRequired,
  ServiceUnavailable,
  TooManyRequests,
  UnprocessableEntity,
} from "../http/errors";
import {
  AgentRecordSchema,
  AgentRunSchema,
  AgentScheduleSchema,
  AgentSecretSummarySchema,
  CreateAgentPayloadSchema,
  InlineScheduleInputSchema,
  PutAgentSecretPayloadSchema,
  SendMessagePayloadSchema,
  UpdateAgentPayloadSchema,
  UpdateSchedulePayloadSchema,
  WorkspaceCheckpointSchema,
} from "../schemas/agents";
import { OkResponse } from "../schemas/common";

export class AgentsGroup extends HttpApiGroup.make("agents")
  .add(
    HttpApiEndpoint.get("listAgents", "/agents", {
      success: Schema.Struct({ agents: Schema.Array(AgentRecordSchema) }),
    }).annotate(OpenApi.Summary, "List agents in the organization"),
    HttpApiEndpoint.post("createAgent", "/agents", {
      payload: CreateAgentPayloadSchema,
      success: AgentRecordSchema,
      error: [BadRequest, Conflict, PaymentRequired, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Create an addressable Wakebox agent"),
    HttpApiEndpoint.get("getAgent", "/agents/:id", {
      params: { id: Schema.String },
      success: AgentRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Fetch an agent"),
    HttpApiEndpoint.patch("updateAgent", "/agents/:id", {
      params: { id: Schema.String },
      payload: UpdateAgentPayloadSchema,
      success: AgentRecordSchema,
      error: [BadRequest, NotFound, UnprocessableEntity],
    }).annotate(
      OpenApi.Summary,
      "Hot-update model, prompt, tools, budget, or policies with zero restart",
    ),
    HttpApiEndpoint.delete("deleteAgent", "/agents/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete an agent and stop base fee accrual"),

    // Execution & lifecycle
    HttpApiEndpoint.post("sendMessage", "/agents/:id/messages", {
      params: { id: Schema.String },
      payload: SendMessagePayloadSchema,
      success: AgentRunSchema,
      error: [BadRequest, NotFound, PaymentRequired, TooManyRequests, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Wake agent if sleeping and run an OpenCode turn"),
    HttpApiEndpoint.get("listRuns", "/agents/:id/runs", {
      params: { id: Schema.String },
      success: Schema.Struct({ runs: Schema.Array(AgentRunSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List runs for an agent"),
    HttpApiEndpoint.get("getRun", "/agents/:id/runs/:runId", {
      params: { id: Schema.String, runId: Schema.String },
      success: AgentRunSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Get a specific agent run"),
    HttpApiEndpoint.post("cancelRun", "/agents/:id/runs/:runId/cancel", {
      params: { id: Schema.String, runId: Schema.String },
      success: AgentRunSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Cancel an in-flight run"),
    HttpApiEndpoint.post("wakeAgent", "/agents/:id/wake", {
      params: { id: Schema.String },
      success: AgentRecordSchema,
      error: [NotFound, PaymentRequired, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Wake a sleeping agent container"),
    HttpApiEndpoint.post("sleepAgent", "/agents/:id/sleep", {
      params: { id: Schema.String },
      success: AgentRecordSchema,
      error: [NotFound, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Checkpoint and sleep an awake agent container"),
    HttpApiEndpoint.post("resumeAgent", "/agents/:id/resume", {
      params: { id: Schema.String },
      success: AgentRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Clear paused_budget status after raising budget caps"),
    HttpApiEndpoint.post("killAgent", "/agents/:id/kill", {
      params: { id: Schema.String },
      success: AgentRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Force-stop an agent and revoke its wake-epoch proxy token"),

    // Container secrets
    HttpApiEndpoint.get("listAgentSecrets", "/agents/:id/secrets", {
      params: { id: Schema.String },
      success: Schema.Struct({ secrets: Schema.Array(AgentSecretSummarySchema) }),
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "List container runtime secret metadata (write-only values omitted)",
    ),
    HttpApiEndpoint.put("putAgentSecret", "/agents/:id/secrets/:name", {
      params: { id: Schema.String, name: Schema.String },
      payload: PutAgentSecretPayloadSchema,
      success: AgentSecretSummarySchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Create or live-rotate a container tmpfs/env/http_header secret"),
    HttpApiEndpoint.delete("deleteAgentSecret", "/agents/:id/secrets/:name", {
      params: { id: Schema.String, name: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Revoke and immediately unlink a container runtime secret"),

    // Workspace snapshots
    HttpApiEndpoint.get("listCheckpoints", "/agents/:id/workspace/checkpoints", {
      params: { id: Schema.String },
      success: Schema.Struct({ checkpoints: Schema.Array(WorkspaceCheckpointSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List versioned R2 /workspace + opencode.db checkpoints"),
    HttpApiEndpoint.post("restoreCheckpoint", "/agents/:id/workspace/restore", {
      params: { id: Schema.String },
      payload: Schema.Struct({ checkpointId: Schema.String }),
      success: OkResponse,
      error: [NotFound, BadRequest],
    }).annotate(OpenApi.Summary, "Restore an agent's /workspace to a previous R2 checkpoint"),
    HttpApiEndpoint.post("resetWorkspace", "/agents/:id/workspace/reset", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "Reset /workspace to clean state without losing centralized memories",
    ),

    // Schedules & Crons
    HttpApiEndpoint.get("listSchedules", "/agents/:id/schedules", {
      params: { id: Schema.String },
      success: Schema.Struct({ schedules: Schema.Array(AgentScheduleSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List provisioned and self-scheduled crons/timers"),
    HttpApiEndpoint.post("createSchedule", "/agents/:id/schedules", {
      params: { id: Schema.String },
      payload: InlineScheduleInputSchema,
      success: AgentScheduleSchema,
      error: [BadRequest, NotFound, Conflict, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Create a timezone-aware cron or one-shot DO Alarm schedule"),
    HttpApiEndpoint.patch("updateSchedule", "/agents/:id/schedules/:scheduleId", {
      params: { id: Schema.String, scheduleId: Schema.String },
      payload: UpdateSchedulePayloadSchema,
      success: AgentScheduleSchema,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Update or pause a schedule"),
    HttpApiEndpoint.delete("deleteSchedule", "/agents/:id/schedules/:scheduleId", {
      params: { id: Schema.String, scheduleId: Schema.String },
      success: OkResponse,
      error: [Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Delete a schedule"),
    HttpApiEndpoint.post("triggerSchedule", "/agents/:id/schedules/:scheduleId/trigger", {
      params: { id: Schema.String, scheduleId: Schema.String },
      success: AgentRunSchema,
      error: [NotFound, PaymentRequired],
    }).annotate(OpenApi.Summary, "Trigger a schedule immediately"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "Agents, Execution, Secrets & Schedules") {}
