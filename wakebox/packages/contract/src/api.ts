import { HttpApi, OpenApi } from "effect/http-api";
import { withWakeboxApiDefaults } from "./http/auth";
import { AgentsGroup } from "./groups/agents";
import { BillingObservabilityGroup } from "./groups/billing";
import { ConnectGroup } from "./groups/connect";
import { CredentialsGroup } from "./groups/credentials";
import { MemoriesGroup } from "./groups/memories";
import { WakeboxSessionGroup } from "./groups/session";

export const WAKEBOX_API_GROUPS = [
  WakeboxSessionGroup,
  CredentialsGroup,
  AgentsGroup,
  MemoriesGroup,
  ConnectGroup,
  BillingObservabilityGroup,
] as const;

export class WakeboxApi extends withWakeboxApiDefaults(
  HttpApi.make("wakebox")
    .add(WakeboxSessionGroup)
    .add(CredentialsGroup)
    .add(AgentsGroup)
    .add(MemoriesGroup)
    .add(ConnectGroup)
    .add(BillingObservabilityGroup)
    .annotate(OpenApi.Title, "Wakebox Control Plane API")
    .annotate(OpenApi.Version, "1.0.0")
    .annotate(
      OpenApi.Description,
      "Addressable agent containers that sleep at $0. Manage agents, streaming runs, RAM-only secrets, centralized memories, schedules, White-Label Git Connect, Stripe billing meters, alerts, and BYO runners.",
    )
    .annotate(OpenApi.Servers, [{ url: "https://api.wakebox.io", description: "Production API" }]),
) {}
