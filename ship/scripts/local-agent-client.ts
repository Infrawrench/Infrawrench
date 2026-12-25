import type {
  AgentClient,
  AgentCreateBody,
  AgentSession,
  AgentVmAccount,
} from "../../app/packages/ui/src/agents/types";

// This module completely replaces the local desktop AgentClient in the
// disposable comparison renderer. It has no RPC, filesystem or network bridge.
const account: AgentVmAccount = {
  accountId: "ship-local-00000000-0000-4000-8000-000000000001",
  accountName: "Test cloud",
  pluginId: "example",
  pluginName: "Example Cloud",
  resourceTypeId: "vm",
  resourceTypeName: "Instance",
  defaultUsername: "ops",
  defaultFields: { region: "demo" },
  hiddenFieldKeys: [],
};

export function createDesktopAgentClient(): AgentClient {
  if (sessionStorage.getItem("fixture-local-agents") !== "local-agents")
    throw Error("Local AgentClient is not armed");
  const state: { created: AgentCreateBody[]; deleted: string[]; sessions: AgentSession[] } = {
    created: [],
    deleted: [],
    sessions: [],
  };
  Object.assign(window, { __localAgentFixture: state });
  async function unavailable(): Promise<never> {
    throw Error("No external operation in the local agent comparison");
  }
  return {
    async listAccounts() {
      return [structuredClone(account)];
    },
    async listServiceAccounts() {
      return [];
    },
    async listSessions() {
      return structuredClone(state.sessions);
    },
    async getSettings() {
      return null;
    },
    saveSettings: unavailable,
    pickLocalRepoPath: unavailable,
    openSession: unavailable,
    reconcileSession: unavailable,
    async createSession(body) {
      if (
        state.created.length ||
        body.settings.accountId !== account.accountId ||
        body.settings.resourceTypeId !== "vm" ||
        body.settings.pluginId !== "example" ||
        body.settings.tool !== "codex" ||
        body.settings.fields.region !== "demo" ||
        body.projectName !== "Local review" ||
        body.repo !== "https://example.invalid/demo.git" ||
        body.workspaceName !== "demo"
      )
        throw Error("Unexpected synthetic agent request");
      state.created.push(structuredClone(body));
      const session: AgentSession = {
        id: "260b98c3-0000-4000-8000-000000000001",
        projectName: body.projectName,
        repo: body.repo,
        workspaceName: body.workspaceName,
        accountId: account.accountId,
        pluginId: account.pluginId,
        resourceTypeId: account.resourceTypeId,
        tool: body.settings.tool,
        surface: "terminal",
        branchName: "infrawrench/agent-260b98c3",
        status: "up",
        vmResourceId: account.accountId + ":vm:demo",
        logs: [
          "Agent session created.",
          "Setup policy: conservative detection.",
          "Setup plan: workspace ~/demo.",
          "Setup plan: initial workspace pull from Git remote.",
          "Setup plan: runtimes node latest (latest).",
          "Setup plan warning: Git URL sessions are cloned on the VM, so project runtime detection is deferred until the repository is available remotely.",
          "Synthetic workspace prepared.",
          "Ready.",
        ],
      };
      state.sessions.push(session);
      return structuredClone(session);
    },
    async deleteSession(id) {
      if (!state.sessions.length || id !== state.sessions[0].id)
        throw Error("Unexpected session removal");
      state.deleted.push(id);
      state.sessions = [];
    },
  };
}
