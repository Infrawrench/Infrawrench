// Effect and IPC adapter for the shared local agent setup pipeline.
import { dialog } from "electron";
import path from "node:path";
import { workflowSshExec } from "./ssh-tunnel";
import { sftpUpload, sftpDownloadToBuffer } from "./sftp";
import { getDb, isDialogBlessedPath } from "./main-utils";
import { Context, Effect, Layer } from "effect";
import { errorMessage } from "../shared/rpc/errors";
import { AgentSetupError } from "../shared/rpc/groups/agent-setup";
import type { AgentSetupPlan } from "@infrawrench/ui/agents" with { "resolution-mode": "import" };
import { createAgentSetup, expandHomePath } from "./agent-setup-core";
export type { AgentTool, WorkflowSshConfig, SftpCfg } from "./agent-setup-core";

export const { planAgentSetup, syncAgentFiles, reconcileAgentBranch } = createAgentSetup({
  async exec(config, command) {
    const result = await workflowSshExec(config, command, true);
    return {
      code: result.code,
      stdout: Buffer.from(result.stdoutBase64, "base64").toString("utf8"),
      stderr: Buffer.from(result.stderrBase64, "base64").toString("utf8"),
    };
  },
  download: sftpDownloadToBuffer,
  upload: async (config, remote, data) => {
    await sftpUpload(config, remote, data, { skipHostKeyCheck: true });
  },
  inspect: ensureLocalPathAllowed,
  accessRepo: ensureAgentRepoPathAllowed,
  includeToolConfig: true,
});

async function ensureLocalPathAllowed(localPath: string, description: string): Promise<void> {
  if (isDialogBlessedPath(localPath)) return;
  const choice = await dialog.showMessageBox({
    type: "warning",
    title: "Confirm local file access",
    message: `Infrawrench wants to ${description}.`,
    detail: localPath,
    buttons: ["Allow", "Cancel"],
    defaultId: 1,
    cancelId: 1,
  });
  if (choice.response !== 0) {
    throw new Error(`Local file access denied for ${localPath}`);
  }
}

async function ensureAgentRepoPathAllowed(localPath: string): Promise<void> {
  if (isDialogBlessedPath(localPath)) return;
  const resolved = path.resolve(expandHomePath(localPath));
  const db = await getDb();
  const rows = await db.select<Array<{ repo: string }>>("SELECT repo FROM agent_sessions");
  const isSessionRepo = rows.some((row) => path.resolve(expandHomePath(row.repo)) === resolved);
  if (!isSessionRepo) {
    throw new Error(`Local agent repository is not associated with an agent session: ${localPath}`);
  }
}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new AgentSetupError({ message: errorMessage(cause) }),
  });

/** The agent VM setup pipeline, as the RPC handlers call it. */
export class AgentSetup extends Context.Service<
  AgentSetup,
  {
    readonly plan: (
      input: Parameters<typeof planAgentSetup>[0],
    ) => Effect.Effect<AgentSetupPlan, AgentSetupError>;
    readonly syncFiles: (
      input: Parameters<typeof syncAgentFiles>[0],
    ) => Effect.Effect<Awaited<ReturnType<typeof syncAgentFiles>>, AgentSetupError>;
    readonly reconcile: (
      input: Parameters<typeof reconcileAgentBranch>[0],
    ) => Effect.Effect<{ message: string }, AgentSetupError>;
  }
>()("infrawrench/desktop/AgentSetup") {
  static readonly layer = Layer.succeed(AgentSetup)(
    AgentSetup.of({
      plan: (input) => attempt(() => planAgentSetup(input)),
      syncFiles: (input) => attempt(() => syncAgentFiles(input)),
      reconcile: (input) => attempt(() => reconcileAgentBranch(input)),
    }),
  );
}
