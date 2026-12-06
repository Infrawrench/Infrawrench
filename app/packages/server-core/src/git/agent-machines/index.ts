/**
 * The agent machines pass as the poller runs it: on the database, with the
 * organisation's connection as the host and a branch-bound job token as
 * the machine's forge credential.
 */
import { mintGitJobToken } from "../../ci/source.js";
import { MACHINE_TOKEN_TTL_SECONDS } from "./decide.js";
import { accountMachineHost } from "./host.js";
import { runAgentMachinesPass } from "./pass.js";
import { databaseMachineStore } from "./store.js";

export async function runGitAgentMachinesPass(): Promise<void> {
  await runAgentMachinesPass({
    store: databaseMachineStore,
    host: accountMachineHost,
    mintToken: (work) =>
      mintGitJobToken(work.repositoryId, "agent-machine", {
        access: "write",
        ttlSeconds: MACHINE_TOKEN_TTL_SECONDS,
        ref: work.ref,
      }),
  });
}
