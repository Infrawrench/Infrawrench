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
  CreateMachinePayloadSchema,
  CreateThreadPayloadSchema,
  InlineScheduleInputSchema,
  MachineRecordSchema,
  MachineRunSchema,
  MachineScheduleSchema,
  MachineSecretSummarySchema,
  MachineThreadSchema,
  PutMachineSecretPayloadSchema,
  SendMessagePayloadSchema,
  UpdateMachinePayloadSchema,
  UpdateSchedulePayloadSchema,
  UpdateThreadPayloadSchema,
  WorkspaceCheckpointSchema,
} from "../schemas/machines";
import { OkResponse } from "../schemas/common";

export class MachinesGroup extends HttpApiGroup.make("machines")
  .add(
    // Machine CRUD
    HttpApiEndpoint.get("listMachines", "/machines", {
      success: Schema.Struct({ machines: Schema.Array(MachineRecordSchema) }),
    }).annotate(OpenApi.Summary, "List machines in the organization"),
    HttpApiEndpoint.post("createMachine", "/machines", {
      payload: CreateMachinePayloadSchema,
      success: MachineRecordSchema,
      error: [BadRequest, Conflict, PaymentRequired, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Create an addressable Wakebox machine"),
    HttpApiEndpoint.get("getMachine", "/machines/:id", {
      params: { id: Schema.String },
      success: MachineRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Fetch a machine"),
    HttpApiEndpoint.patch("updateMachine", "/machines/:id", {
      params: { id: Schema.String },
      payload: UpdateMachinePayloadSchema,
      success: MachineRecordSchema,
      error: [BadRequest, NotFound, UnprocessableEntity],
    }).annotate(
      OpenApi.Summary,
      "Hot-update model, prompt, tools, budget, or policies with zero restart",
    ),
    HttpApiEndpoint.delete("deleteMachine", "/machines/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete a machine, stop its container, and stop base fee accrual"),

    // Threads inside a machine
    HttpApiEndpoint.get("listThreads", "/machines/:id/threads", {
      params: { id: Schema.String },
      success: Schema.Struct({ threads: Schema.Array(MachineThreadSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List conversation threads inside a machine"),
    HttpApiEndpoint.post("createThread", "/machines/:id/threads", {
      params: { id: Schema.String },
      payload: CreateThreadPayloadSchema,
      success: MachineThreadSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Create a new conversation thread inside a machine"),
    HttpApiEndpoint.get("getThread", "/machines/:id/threads/:threadId", {
      params: { id: Schema.String, threadId: Schema.String },
      success: MachineThreadSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Fetch a thread inside a machine"),
    HttpApiEndpoint.patch("updateThread", "/machines/:id/threads/:threadId", {
      params: { id: Schema.String, threadId: Schema.String },
      payload: UpdateThreadPayloadSchema,
      success: MachineThreadSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Rename, archive, or change model/prompt override on a thread"),
    HttpApiEndpoint.delete("deleteThread", "/machines/:id/threads/:threadId", {
      params: { id: Schema.String, threadId: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete a thread and its run history"),
    HttpApiEndpoint.get("listThreadRuns", "/machines/:id/threads/:threadId/runs", {
      params: { id: Schema.String, threadId: Schema.String },
      success: Schema.Struct({ runs: Schema.Array(MachineRunSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List runs inside a specific machine thread"),
    HttpApiEndpoint.post("sendThreadMessage", "/machines/:id/threads/:threadId/messages", {
      params: { id: Schema.String, threadId: Schema.String },
      payload: SendMessagePayloadSchema,
      success: MachineRunSchema,
      error: [BadRequest, NotFound, PaymentRequired, TooManyRequests, ServiceUnavailable],
    }).annotate(
      OpenApi.Summary,
      "Wake machine if sleeping and run a turn inside a specific thread",
    ),

    // Execution & lifecycle
    HttpApiEndpoint.post("sendMessage", "/machines/:id/messages", {
      params: { id: Schema.String },
      payload: SendMessagePayloadSchema,
      success: MachineRunSchema,
      error: [BadRequest, NotFound, PaymentRequired, TooManyRequests, ServiceUnavailable],
    }).annotate(
      OpenApi.Summary,
      "Wake machine if sleeping and run a turn (uses threadId or creates/reuses default thread)",
    ),
    HttpApiEndpoint.get("listRuns", "/machines/:id/runs", {
      params: { id: Schema.String },
      query: { threadId: Schema.optional(Schema.String) },
      success: Schema.Struct({ runs: Schema.Array(MachineRunSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List runs for a machine (optionally filtered by threadId)"),
    HttpApiEndpoint.get("getRun", "/machines/:id/runs/:runId", {
      params: { id: Schema.String, runId: Schema.String },
      success: MachineRunSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Get a specific machine run"),
    HttpApiEndpoint.post("cancelRun", "/machines/:id/runs/:runId/cancel", {
      params: { id: Schema.String, runId: Schema.String },
      success: MachineRunSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Cancel an in-flight run"),
    HttpApiEndpoint.post("wakeMachine", "/machines/:id/wake", {
      params: { id: Schema.String },
      success: MachineRecordSchema,
      error: [NotFound, PaymentRequired, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Wake a sleeping machine container"),
    HttpApiEndpoint.post("sleepMachine", "/machines/:id/sleep", {
      params: { id: Schema.String },
      success: MachineRecordSchema,
      error: [NotFound, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Checkpoint and sleep an awake machine container"),
    HttpApiEndpoint.post("resumeMachine", "/machines/:id/resume", {
      params: { id: Schema.String },
      success: MachineRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Clear paused_budget status after raising budget caps"),
    HttpApiEndpoint.post("killMachine", "/machines/:id/kill", {
      params: { id: Schema.String },
      success: MachineRecordSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Force-stop a machine and revoke its wake-epoch proxy token"),

    // Container secrets
    HttpApiEndpoint.get("listMachineSecrets", "/machines/:id/secrets", {
      params: { id: Schema.String },
      success: Schema.Struct({ secrets: Schema.Array(MachineSecretSummarySchema) }),
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "List container runtime secret metadata (write-only values omitted)",
    ),
    HttpApiEndpoint.put("putMachineSecret", "/machines/:id/secrets/:name", {
      params: { id: Schema.String, name: Schema.String },
      payload: PutMachineSecretPayloadSchema,
      success: MachineSecretSummarySchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Create or live-rotate a container tmpfs/env/http_header secret"),
    HttpApiEndpoint.delete("deleteMachineSecret", "/machines/:id/secrets/:name", {
      params: { id: Schema.String, name: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Revoke and immediately unlink a container runtime secret"),

    // Workspace snapshots
    HttpApiEndpoint.get("listCheckpoints", "/machines/:id/workspace/checkpoints", {
      params: { id: Schema.String },
      success: Schema.Struct({ checkpoints: Schema.Array(WorkspaceCheckpointSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List versioned R2 /workspace checkpoints"),
    HttpApiEndpoint.post("restoreCheckpoint", "/machines/:id/workspace/restore", {
      params: { id: Schema.String },
      payload: Schema.Struct({ checkpointId: Schema.String }),
      success: OkResponse,
      error: [NotFound, BadRequest],
    }).annotate(OpenApi.Summary, "Restore a machine's /workspace to a previous R2 checkpoint"),
    HttpApiEndpoint.post("resetWorkspace", "/machines/:id/workspace/reset", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(
      OpenApi.Summary,
      "Reset /workspace to clean state without losing centralized memories",
    ),

    // Schedules & Crons
    HttpApiEndpoint.get("listSchedules", "/machines/:id/schedules", {
      params: { id: Schema.String },
      success: Schema.Struct({ schedules: Schema.Array(MachineScheduleSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List provisioned and self-scheduled crons/timers"),
    HttpApiEndpoint.post("createSchedule", "/machines/:id/schedules", {
      params: { id: Schema.String },
      payload: InlineScheduleInputSchema,
      success: MachineScheduleSchema,
      error: [BadRequest, NotFound, Conflict, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Create a timezone-aware cron or one-shot DO Alarm schedule"),
    HttpApiEndpoint.patch("updateSchedule", "/machines/:id/schedules/:scheduleId", {
      params: { id: Schema.String, scheduleId: Schema.String },
      payload: UpdateSchedulePayloadSchema,
      success: MachineScheduleSchema,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    }).annotate(OpenApi.Summary, "Update or pause a schedule"),
    HttpApiEndpoint.delete("deleteSchedule", "/machines/:id/schedules/:scheduleId", {
      params: { id: Schema.String, scheduleId: Schema.String },
      success: OkResponse,
      error: [Forbidden, NotFound],
    }).annotate(OpenApi.Summary, "Delete a schedule"),
    HttpApiEndpoint.post("triggerSchedule", "/machines/:id/schedules/:scheduleId/trigger", {
      params: { id: Schema.String, scheduleId: Schema.String },
      success: MachineRunSchema,
      error: [NotFound, PaymentRequired, ServiceUnavailable],
    }).annotate(OpenApi.Summary, "Trigger a schedule immediately"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "Machines, Threads, Secrets & Schedules") {}
