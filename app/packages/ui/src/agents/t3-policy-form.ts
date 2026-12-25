import {
  compactT3CodePolicy,
  t3CodeKnownSetting,
  type T3CodePolicy,
  type T3CodePolicyIssue,
  type T3CodePolicyLimits,
  type T3CodePolicySettingKind,
} from "./t3-policy.js";

type Gt = (message: string, values?: Record<string, string>) => string;

export interface SettingRow {
  id: number;
  path: string;
  value: unknown;
  locked: boolean;
  /** Custom paths: the JSON text as typed, and whether it parses. */
  raw?: string;
  rawError?: boolean;
}

export function runtimeModeLabel(mode: string, gt: Gt): string {
  switch (mode) {
    case "approval-required":
      return gt("Supervised");
    case "auto-accept-edits":
      return gt("Auto-accept edits");
    case "auto":
      return gt("Auto");
    case "full-access":
      return gt("Full access");
    default:
      return mode;
  }
}

export function settingLabel(path: string, gt: Gt): string {
  switch (path) {
    case "defaultRuntimeMode":
      return gt("Default permission mode");
    case "enableAgentBrowserAccess":
      return gt("Agents can use the browser");
    case "enableAgentDeviceAccess":
      return gt("Agents can control devices");
    case "guestSharingEnabled":
      return gt("Guest links to threads");
    case "linkedEnvironmentsEnabled":
      return gt("Links to other machines");
    case "enableProviderUpdateChecks":
      return gt("Check providers for updates");
    case "continueThreadsAfterServerUpdate":
      return gt("Continue threads after a server update");
    case "defaultAutoPull":
      return gt("Pull projects automatically");
    case "newWorktreesStartFromOrigin":
      return gt("New worktrees start from origin");
    case "removeAgentCreditsOnMerge":
      return gt("Remove agent credits on merge");
    case "reviewGuidesEnabled":
      return gt("Review guides");
    case "idleCompaction":
      return gt("Compact idle threads");
    case "responseStreamingMode":
      return gt("Response streaming");
    case "branchNamingMode":
      return gt("Branch naming");
    case "branchNamePrefix":
      return gt("Branch name prefix");
    case "threadTitleInstructions":
      return gt("Thread title instructions");
    case "branchNameInstructions":
      return gt("Branch name instructions");
    case "storageCleanup.logsAfterDays":
      return gt("Delete logs after (days)");
    case "storageCleanup.browserArtifactsAfterDays":
      return gt("Delete browser artifacts after (days)");
    default:
      return path;
  }
}

export function enumOptionLabel(path: string, value: string, gt: Gt): string {
  if (path === "defaultRuntimeMode") return runtimeModeLabel(value, gt);
  switch (`${path}:${value}`) {
    case "idleCompaction:onReturn":
      return gt("When you return");
    case "idleCompaction:beforeCacheExpires":
      return gt("Before the cache expires (beta)");
    case "idleCompaction:off":
      return gt("Never");
    case "responseStreamingMode:turn":
      return gt("Whole turn");
    case "responseStreamingMode:paragraph":
      return gt("By paragraph");
    case "branchNamingMode:static":
      return gt("Static");
    case "branchNamingMode:semantic":
      return gt("Semantic");
    case "branchNamingMode:custom":
      return gt("Custom");
    default:
      return value;
  }
}

/** Translated explanation for each validation issue (the module's own text is English). */
export function issueText(issue: T3CodePolicyIssue, gt: Gt): string {
  const detail = issue.detail ?? "";
  const path = issue.path;
  switch (issue.code) {
    case "not-an-object":
      return gt("The policy must be a JSON object.");
    case "too-large":
      return gt("The policy is larger than 64 KB.");
    case "unknown-key":
      return gt('T3 Code does not know "{key}" at {path} and would refuse to start.', {
        key: detail,
        path,
      });
    case "wrong-type":
      return gt("{path} has the wrong type.", { path });
    case "schema-version":
      return gt("schemaVersion must be 1.");
    case "organization-required":
      return gt("Name the organization users see.");
    case "empty-string":
      return gt("{path} cannot be empty.", { path });
    case "https-required":
      return gt("The update feed must be an https URL.");
    case "empty-list":
      return gt("{path} cannot be an empty list.", { path });
    case "unknown-runtime-mode":
      return gt("Unknown permission mode.");
    case "unknown-client":
      return gt('Unknown client "{value}".', { value: detail });
    case "unknown-driver":
      return gt('Unknown provider "{value}".', { value: detail });
    case "duplicate":
      return gt("{value} is listed twice.", { value: detail });
    case "invalid-env-name":
      return gt('"{value}" is not a valid environment variable name.', { value: detail });
    case "updates-mode-required":
      return gt("Choose whether T3 Code checks for updates.");
    case "invalid-setting-path":
      return gt('"{value}" is not a setting path.', { value: detail });
    case "unmanageable-setting":
      return gt(
        "{value} holds per-project values and cannot be managed. Manage the top-level setting instead.",
        { value: detail },
      );
    case "derived-setting":
      return gt("Manage idleCompaction, not the older compactIdleThreads.");
    case "worktree-lock-incomplete":
      return gt(
        "worktreeCleanup overrides the worktree cleanup rules, so lock it along with them.",
      );
    case "provider-instance-field-lock":
      return gt(
        "Lock a provider instance as a whole, or pin single fields under Provider settings.",
      );
    case "provider-instance-default":
      return gt(
        "A default cannot add a provider instance, because users could never remove it. Lock it instead.",
      );
    case "setting-value-required":
      return gt("{path} needs a value.", { path });
    case "setting-value-type":
      return gt("{path} has a value of the wrong type.", { path });
    case "default-above-max-runtime-mode":
      return gt("The default permission mode cannot be broader than the maximum.");
    case "remote-client-required":
      return gt(
        "An agent VM is only reachable remotely, so remote clients must stay allowed or nobody can connect to it.",
      );
    case "connect-off-with-t3-connect":
      return gt(
        "These servers are reached through T3 Connect, which this policy turns off. Allow T3 Connect, or switch T3 Code access to Tailscale.",
      );
    case "tool-driver-not-allowed":
      return gt(
        "The policy does not allow the provider these servers run. Allow it, or change the Tool.",
      );
    case "codex-not-allowed":
      return gt(
        "T3 Code generates thread titles with Codex by default. Without Codex, set textGenerationModelSelection to an allowed provider.",
      );
    case "secret-in-policy":
      return gt(
        "{value} looks like a credential. Every user on the server can read the policy, so keep credentials out of it.",
        { value: detail },
      );
    case "feed-url-desktop-only":
      return gt(
        "Only the T3 Code desktop app reads the update feed; the server on an agent VM updates through npm.",
      );
  }
}

export function rowsFromPolicy(policy: T3CodePolicy | null): SettingRow[] {
  return Object.entries(policy?.settings ?? {}).map(([path, setting], index) => {
    const known = t3CodeKnownSetting(path);
    return {
      id: index + 1,
      path,
      value: setting.value,
      locked: setting.locked,
      ...(known ? {} : { raw: JSON.stringify(setting.value ?? null, null, 2) }),
    };
  });
}

export function defaultValueFor(type: T3CodePolicySettingKind): unknown {
  switch (type.kind) {
    case "boolean":
      return false;
    case "enum":
      return type.options[0];
    case "string":
      return "";
    case "days":
      return 30;
  }
}

export function formPolicyDocument(
  organization: string,
  supportUrl: string,
  rows: SettingRow[],
  limits: T3CodePolicyLimits,
): T3CodePolicy {
  const settings = Object.fromEntries(
    rows.map(({ path, value, locked }) => [path, { value, locked }]),
  );
  return compactT3CodePolicy({
    schemaVersion: 1,
    organization,
    ...(supportUrl.trim() ? { supportUrl } : {}),
    ...(rows.length ? { settings } : {}),
    limits,
  });
}
