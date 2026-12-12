import { HttpApi } from "effect/http-api";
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
    .add(BillingObservabilityGroup),
) {}
