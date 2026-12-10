import type { ReactNode } from "react";
import { GeneralSection } from "./GeneralSection.js";
import { AppsSection } from "./AppsSection.js";
import { TeamSection } from "./TeamSection.js";
import { RolesSection } from "./RolesSection.js";
import { CostVisibilitySection } from "./CostVisibilitySection.js";
import { AccessRequestsSection } from "./AccessRequestsSection.js";
import { JitAccessPoliciesSection } from "./JitAccessPoliciesSection.js";
import { SshKeysSection } from "./SshKeysSection.js";
import { SshHostKeysSection } from "./SshHostKeysSection.js";
import { SessionRecordingsSection } from "./SessionRecordingsSection.js";
import { BastionsSection } from "./BastionsSection.js";
import { ApiKeysSection } from "./ApiKeysSection.js";
import { AgentsSection } from "./AgentsSection.js";
import { CredentialHygieneSection } from "./CredentialHygieneSection.js";
import { FreezesSection } from "./FreezesSection.js";
import { TagPolicySection } from "./TagPolicySection.js";
import { TagKeysSection } from "./TagKeysSection.js";
import { BillingRulesSection } from "./BillingRulesSection.js";
import { CostCentresSection } from "./CostCentresSection.js";
import { VirtualTagsSection } from "./VirtualTagsSection.js";
import { ConfigAsCodeSection } from "./ConfigAsCodeSection.js";
import { CurrencySection } from "./CurrencySection.js";
import { CostExportsSection } from "./CostExportsSection.js";
import { AiAttributionSection } from "./AiAttributionSection.js";
import { CustomCostSourcesSection } from "./CustomCostSourcesSection.js";
import { ApprovalsSection } from "./ApprovalsSection.js";
import { NotificationsSection } from "./NotificationsSection.js";
import { OnCallSection } from "./OnCallSection.js";
import { JiraSection } from "./JiraSection.js";
import { LinearSection } from "./LinearSection.js";
import { GithubIssuesSection } from "./GithubIssuesSection.js";
import { PrChecksSection } from "./PrChecksSection.js";
import { GitSection } from "./GitSection.js";
import { HostingSection } from "./HostingSection.js";
import { BillingSection } from "./BillingSection.js";
import { AuditLogSection } from "./AuditLogSection.js";

/**
 * Section key (the URL segment / workspace-tab `section`) → section component.
 * The desktop settings panel switches on this; web's routes render the same
 * components one per route file, so both stay in lockstep with
 * `SETTINGS_SECTIONS`.
 */
export function SettingsSectionBody({ section }: { section: string }): ReactNode {
  switch (section) {
    case "":
      return <GeneralSection />;
    case "apps":
      return <AppsSection />;
    case "team":
      return <TeamSection />;
    case "roles":
      return <RolesSection />;
    case "cost-visibility":
      return <CostVisibilitySection />;
    case "access-requests":
      return <AccessRequestsSection />;
    case "jit-access":
      return <JitAccessPoliciesSection />;
    case "ssh-keys":
      return <SshKeysSection />;
    case "ssh-host-keys":
      return <SshHostKeysSection />;
    case "session-recordings":
      return <SessionRecordingsSection />;
    case "bastions":
      return <BastionsSection />;
    case "api-keys":
      return <ApiKeysSection />;
    case "agents":
      return <AgentsSection />;
    case "credential-hygiene":
      return <CredentialHygieneSection />;
    case "freezes":
      return <FreezesSection />;
    case "tag-policy":
      return <TagPolicySection />;
    case "tag-keys":
      return <TagKeysSection />;
    case "cost-centres":
      return <CostCentresSection />;
    case "virtual-tags":
      return <VirtualTagsSection />;
    case "billing-rules":
      return <BillingRulesSection />;
    case "config":
      return <ConfigAsCodeSection />;
    case "currency":
      return <CurrencySection />;
    case "cost-exports":
      return <CostExportsSection />;
    case "ai-attribution":
      return <AiAttributionSection />;
    case "custom-cost-sources":
      return <CustomCostSourcesSection />;
    case "approvals":
      return <ApprovalsSection />;
    case "on-call":
      return <OnCallSection />;
    case "paging":
      return <NotificationsSection />;
    case "jira":
      return <JiraSection />;
    case "linear":
      return <LinearSection />;
    case "github-issues":
      return <GithubIssuesSection />;
    case "pr-checks":
      return <PrChecksSection />;
    case "git":
      return <GitSection />;
    case "hosting":
      return <HostingSection />;
    case "billing":
      return <BillingSection />;
    case "audit-log":
      return <AuditLogSection />;
    default:
      return <GeneralSection />;
  }
}
