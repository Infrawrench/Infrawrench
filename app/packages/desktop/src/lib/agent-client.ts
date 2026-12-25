import * as operations from "@infrawrench/ui/agents";
import type { AgentClient } from "@infrawrench/ui/agents";
import { dispatchResourcesChanged } from "@infrawrench/ui";
import { getDb } from "../db/client";
import { loadPlugins } from "../plugins/loader";
import { createLocalAgentClient } from "./agent-client-core";
import { createPluginClient } from "./plugin-client";
import { listLocalSshInstallAccounts } from "./ssh-install";
import { showOpenDialog } from "./app-shell";
import { ensureAgentSshKey, getLocalSshPrivateKey } from "./local-secrets";
import { DesktopRpcClient, runRpc } from "./rpc/client";

export function createDesktopAgentClient(): AgentClient {
  return createLocalAgentClient({
    operations,
    getDb,
    loadPlugins,
    createPluginClient,
    listLocalSshInstallAccounts,
    dispatchResourcesChanged,
    ensureAgentSshKey,
    getLocalSshPrivateKey,
    async removePins(resourceId) {
      const db = await getDb();
      await db.execute("DELETE FROM dashboard_pins WHERE resource_id = $1", [resourceId]);
    },
    resumeOnList: true,
    schedule(id, setup) {
      void setup().catch((error) => {
        console.warn(`Agent VM setup failed for ${id}`, error);
      });
    },
    async pickLocalRepoPath(): Promise<string | null> {
      const result = await showOpenDialog({
        properties: ["openDirectory"],
        title: "Choose local repository",
      });
      if (result.canceled) return null;
      return result.filePaths?.[0] ?? null;
    },
    plan: (input) => runRpc(DesktopRpcClient.use((rpc) => rpc.AgentPlanSetup(input))),
    reconcile: (input) => runRpc(DesktopRpcClient.use((rpc) => rpc.AgentReconcileFetch(input))),
    sync: (input) => runRpc(DesktopRpcClient.use((rpc) => rpc.AgentSyncFiles(input))),
    upload: async (input) => {
      await runRpc(DesktopRpcClient.use((rpc) => rpc.SftpUpload(input)));
    },
    exec: (config, command, onData) =>
      onData
        ? agentSshStreamCommand(config, command, onData)
        : agentSshExecCommand(config, command),
    install: (config, script) =>
      runRpc(
        DesktopRpcClient.use((rpc) =>
          rpc.WorkflowSshExecScript({ config, script, skipHostKeyCheck: true }),
        ),
      ),
  });
}

async function agentSshExecCommand(
  config: { sshHost: string; sshPort: number; sshUser: string; privateKey: string },
  command: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  const result = await runRpc(
    DesktopRpcClient.use((rpc) => rpc.WorkflowSshExec({ config, command, skipHostKeyCheck: true })),
  );
  return {
    stdout: decodeBase64(result.stdoutBase64),
    stderr: decodeBase64(result.stderrBase64),
    code: result.code,
  };
}

async function agentSshStreamCommand(
  config: { sshHost: string; sshPort: number; sshUser: string; privateKey: string },
  command: string,
  onData: (value: string) => Promise<void>,
): Promise<{ stdout: string; stderr: string; code: number }> {
  let streamId: string | null = null;
  const started = await runRpc(
    DesktopRpcClient.use((rpc) =>
      rpc.WorkflowSshStreamStart({ config, command, skipHostKeyCheck: true }),
    ),
  );
  streamId = started.streamId;
  let stdout = "";
  let stderr = "";
  try {
    for (;;) {
      const id = streamId;
      const chunk = await runRpc(
        DesktopRpcClient.use((rpc) => rpc.WorkflowSshStreamRead({ streamId: id })),
      );
      if (chunk.stdoutBase64) {
        const text = decodeBase64(chunk.stdoutBase64);
        stdout += text;
        await onData(text);
      }
      if (chunk.stderrBase64) {
        const text = decodeBase64(chunk.stderrBase64);
        stderr += text;
        await onData(text);
      }
      if (chunk.done) {
        streamId = null;
        return { stdout, stderr, code: chunk.code ?? 0 };
      }
    }
  } finally {
    if (streamId) {
      const id = streamId;
      await runRpc(
        DesktopRpcClient.use((rpc) => rpc.WorkflowSshStreamClose({ streamId: id })),
      ).catch(() => undefined);
    }
  }
}

function decodeBase64(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
