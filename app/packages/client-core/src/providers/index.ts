// Provider data types used by the TypeScript clients.
export { type LogsFetchParams, type LogsFetchResult } from "./logs.js";

export {
  type CommitmentKind,
  type CommitmentPaymentOption,
  type CommitmentState,
  type CostCapabilityDeclaration,
  type CostEstimate,
  type CostChargeType,
} from "./cost.js";

export {
  type ExtendedSupportCharge,
  type ExtendedSupportCondition,
  type ExtendedSupportDeclaration,
  type ExtendedSupportRateTier,
  type ExtendedSupportRelease,
  type ExtendedSupportSurcharge,
  type ExtendedSupportUnit,
} from "./extended-support.js";

export {
  type IdleFindingAction,
  type IdleMetricEvidence,
  type IdleSavingsEstimate,
  type IdleValueUnit,
} from "./idle-findings.js";

export {
  type RunningImageDeclaration,
  type VulnerabilityArtifactKind,
  type VulnerabilitySeverity,
} from "./vulnerabilities.js";

export {
  type SeatActivityBasis,
  type SeatCategory,
  type SeatDowngrade,
  type SeatPriceSource,
} from "./seats.js";

export { type PreflightDeclaration, PRODUCT_IDS, type ProductId } from "./preflight.js";

export {
  type ResourceDependencyRule,
  type AttachTarget,
  type ExpiryKind,
  type ExpiryFieldRule,
  type DnsRoleDeclaration,
  type DnsZoneRole,
  type DnsRecordRole,
  type DnsServiceHostRule,
  type RightsizingDeclaration,
  type CarbonDeclaration,
  type RightsizingCpuMetric,
  type RightsizingMemoryMetric,
} from "./resource.js";

export { type ResourceInstance } from "./instance.js";

export { type CryptoFieldFlag, type CryptoFieldRole } from "./crypto.js";

export {
  type PostureCheckRule,
  type PostureCondition,
  type PostureSeverity,
  type PostureCategory,
} from "./posture.js";

export {
  type FindingRemediation,
  type IacAttributeChange,
  type IacRemediationHint,
  type RemediationCommand,
  type RemediationCommitment,
  type RemediationFinding,
  type RemediationFindingKind,
  type RemediationPlaceholder,
  type RemediationResource,
  type RemediationTool,
} from "./remediation.js";

export {
  type OrphanCostAnnotation,
  type OrphanCostBasis,
  type ResourceOwnerAnnotation,
  type OrphanedResource,
  type OrphanAccountGroup,
  type OrphanListResponse,
  type OrphanIdleDetail,
} from "./orphans.js";

export {
  type SchemaNode,
  type TextNode,
  type BadgeNode,
  type ResourceStatus,
  type StatusDotNode,
  type KeyValueListNode,
  type ActionNode,
  type SectionNode,
  type HostAction,
  type DetailViewSchema,
  type PeerPaneSchema,
  type PeerPaneResource,
  type StorageObject,
  type KvKeyEntry,
  type KvListResult,
  type MetricSeries,
  type MetricChartNode,
  type TableNode,
  type SpeechPanelCapability,
  type SpeechPanelOption,
  type SynthesizeSpeechPayload,
  type SynthesizeSpeechResult,
  type TranscribeAudioPayload,
  type TranscribeAudioResult,
} from "./schema.js";

export { type UnreadListPart } from "./list-errors.js";

export {
  type CreateResourceConfig,
  type CreateCarbonHint,
  type CreateFieldConfig,
  type ShowWhenCondition,
  type ShowWhenRule,
  type SizeOption,
} from "./create.js";

export { type ShowcaseField } from "./showcase.js";

export {
  type TerraformValue,
  type TerraformExportResult,
  type TerraformExportCapability,
} from "./terraform.js";

export {
  type SshInstallResult,
  type SshInstallAccount,
  type SshInstallInput,
} from "./ssh-install.js";
