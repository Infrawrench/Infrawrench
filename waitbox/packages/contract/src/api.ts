import { HttpApi } from "effect/http-api";
import { withWaitboxApiDefaults } from "./http/auth";
import { AgentsGroup } from "./groups/agents";
import { BillingObservabilityGroup } from "./groups/billing";
import { ConnectGroup } from "./groups/connect";
import { CredentialsGroup } from "./groups/credentials";
import { MemoriesGroup } from "./groups/memories";
import { WaitboxSessionGroup } from "./groups/session";

export const WAITBOX_API_GROUPS = [
  WaitboxSessionGroup,
  CredentialsGroup,
  AgentsGroup,
  MemoriesGroup,
  ConnectGroup,
  BillingObservabilityGroup,
] as const;

export class WaitboxApi extends withWaitboxApiDefaults(
  HttpApi.make("waitbox")
    .add(WaitboxSessionGroup)
    .add(CredentialsGroup)
    .add(AgentsGroup)
    .add(MemoriesGroup)
    .add(ConnectGroup)
    .add(BillingObservabilityGroup),
) {}
