import type { HostPlugin, HostPluginClient, SshInstallAccount } from "@infrawrench/plugin-base";
import type { AgentSetupPlan, AgentTool } from "@infrawrench/ui/agents";
import type { DbClient } from "../db/types";

export interface AgentConnection {
  sshHost: string;
  sshPort: number;
  sshUser: string;
  privateKey: string;
}

export interface AgentExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

// Electron imports the library. The native workspace worker imports the
// same builders directly from the DOM-free source modules.
type AgentOperations = Pick<
  typeof import("@infrawrench/ui/agents"),
  | "AGENT_ENV_REMOTE_PATH"
  | "AGENT_SETUP_FAILED_LOG_PREFIX"
  | "AGENT_SETUP_STEP_PREFIX"
  | "agentToolLabel"
  | "bootstrapReportedComplete"
  | "buildAgentBootstrapCommand"
  | "buildAgentEnvFile"
  | "buildAgentLaunchCommand"
  | "buildAgentRepoSetupCommand"
  | "isCloneableGitRepo"
  | "resolveAgentEnvTemplate"
  | "agentSurfaceOrDefault"
  | "buildT3CodeBootstrapCommand"
  | "buildT3CodeConnectCommand"
  | "buildT3CodeLogoutCommand"
  | "buildT3CodePolicyApplyCommand"
  | "createT3CodeSetupPlan"
  | "isT3CodeSurface"
  | "planT3CodePolicyRollout"
  | "resolveT3CodeAccess"
  | "t3CodeAccessOrDefault"
  | "t3CodePolicyApplyFailure"
  | "t3CodePolicyOrNull"
  | "validateT3CodePolicy"
  | "T3_CODE_PROJECTS_DIR"
  | "buildNibbletsBootstrapCommand"
  | "buildNibbletsSignInCommand"
  | "createNibbletsSetupPlan"
  | "isNibbletsSurface"
  | "NIBBLETS_DIR"
>;

export interface AgentHost {
  operations: AgentOperations;
  getDb(): Promise<DbClient>;
  loadPlugins(): Promise<readonly { plugin: Pick<HostPlugin, "manifest" | "resourceTypes"> }[]>;
  createPluginClient(accountId: string, pluginId: string): Promise<HostPluginClient>;
  listLocalSshInstallAccounts(): Promise<SshInstallAccount[]>;
  ensureAgentSshKey(): Promise<{ id: string; name: string; publicKey: string }>;
  getLocalSshPrivateKey(id: string): Promise<string>;
  dispatchResourcesChanged(detail: string | { accountId: string; resourceTypeId: string }): void;
  removePins?(resourceId: string): Promise<void>;
  pickLocalRepoPath(): Promise<string | null>;
  plan(input: {
    repoPath: string;
    tool: AgentTool;
    workspaceName: string;
  }): Promise<AgentSetupPlan>;
  reconcile(input: {
    config: AgentConnection;
    workspaceName: string;
    branchName: string;
    repoPath: string;
  }): Promise<{ message: string }>;
  sync(input: {
    config: AgentConnection;
    tool: AgentTool;
    remoteHome: string;
    projectDir: string;
    repoPath?: string;
  }): Promise<{ repoFiles: number; configFiles: number; warnings: readonly string[] }>;
  upload(input: {
    config: { host: string; port: number; username: string; privateKey: string };
    remotePath: string;
    data: Uint8Array;
  }): Promise<void>;
  exec(
    config: AgentConnection,
    command: string,
    onData?: (text: string) => Promise<void>,
  ): Promise<AgentExecResult>;
  install(config: AgentConnection, script: string): Promise<string>;
  // An interactive host may run setup in the background. A one-shot worker
  // joins its pending tasks before leaving.
  schedule(id: string, setup: () => Promise<void>): void;
  resumeOnList: boolean;
}
