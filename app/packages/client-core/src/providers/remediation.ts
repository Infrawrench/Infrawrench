import type { CommitmentKind } from "./cost.js";

/**
 * The CLI a command is written for. Open-ended on purpose (a plugin may name
 * its provider's own CLI), but the well-known names below are what surfaces
 * label and group by.
 */
export type RemediationTool =
  | "aws-cli"
  | "gcloud"
  | "az"
  | "doctl"
  | "hcloud"
  | "scw"
  | "linode-cli"
  | "oci"
  | "kubectl"
  | "terraform"
  | "confluent"
  | "atlas"
  | "gh"
  | "twilio"
  | "snowflake-sql"
  | "anyscale"
  | "curl"
  | (string & {});

/** A shell variable a command references instead of a value the row lacks. */
export interface RemediationPlaceholder {
  /** Variable name without the `$`, e.g. "AWS_PROFILE". */
  name: string;
  /** What to set it to, e.g. "The AWS CLI profile for this account". */
  description: string;
}

/** One ready-to-run command. */
export interface RemediationCommand {
  tool: RemediationTool;
  /** The command line itself, values already shell-quoted. */
  command: string;
  /** What the command does, one sentence. */
  description: string;
  /**
   * True when running it destroys data or releases something that cannot be
   * got back (deleting a volume, releasing an address). Surfaces mark these,
   * and plugins precede them with a snapshot/backup command where one exists.
   */
  destructive: boolean;
  /** Shell variables the command expects to be set. */
  placeholders?: RemediationPlaceholder[];
}

/** The stored resource a finding is about. */
export interface RemediationResource {
  resourceTypeId: string;
  displayName: string;
  /** Provider-native id, when the lister stored one. */
  externalId: string | null;
  /** The instance's synced `fields` bag (primitives only). */
  fields: Record<string, string | number | boolean>;
}

/** The commitment an idle-commitment finding is about. */
export interface RemediationCommitment {
  /** Provider-native commitment id (an RI id, a savings plan ARN, a reservation order path). */
  id: string;
  kind: CommitmentKind;
  description: string;
  scope: string | null;
  region: string | null;
}

/**
 * Every finding type the savings surfaces render. A plugin answers the kinds
 * it can and returns `[]` for the rest.
 */
export type RemediationFinding =
  | {
      /** Orphan / idle resource ("Potential savings"). */
      kind: "orphan";
      resource: RemediationResource;
      /** The plugin's own `orphanRule.reason`, or the idle finding's reason. */
      reason: string;
      /**
       * Set when the finding came from a metric-based idle rule
       * (`manifest.idleFindings`) rather than the type's `orphanRule`: the
       * rule id, so a generator can tell "delete the load balancer" from
       * "switch the table to on-demand".
       */
      idleRuleId?: string;
    }
  | {
      /** Right-sizing ("Oversized"). */
      kind: "oversized";
      resource: RemediationResource;
      /** The `rightsizing.sizeFieldKey` the sizes below are values of. */
      sizeFieldKey: string;
      currentSize: string;
      targetSize: string;
      region: string | null;
    }
  | {
      /** A resource under (or suggested for) a sleep/wake schedule. */
      kind: "sleep-schedule";
      resource: RemediationResource;
    }
  | {
      /** A commitment whose utilization fell under the idle threshold. */
      kind: "idle-commitment";
      commitment: RemediationCommitment;
    };

export type RemediationFindingKind = RemediationFinding["kind"];

/** One attribute a Terraform-managed resource should change. */
export interface IacAttributeChange {
  attribute: string;
  /** HCL rendering of the current value; null when the attribute is new. */
  from: string | null;
  /** HCL rendering of the target value; null when it should be removed. */
  to: string | null;
}

/**
 * The resource is managed by Terraform, so running the CLI commands would
 * create drift the next `terraform apply` reverts. The hint says which block
 * to edit, and how.
 */
export interface IacRemediationHint {
  /** Terraform address, e.g. `aws_instance.web`. */
  address: string;
  /** Label of the state document that says so. */
  stateLabel: string | null;
  /** Attribute edits for a resize; empty for a removal. */
  attributeChanges: IacAttributeChange[];
  commands: RemediationCommand[];
}

/** What hosts attach to a finding. */
export interface FindingRemediation {
  commands: RemediationCommand[];
  /** Every placeholder the commands reference, deduplicated. */
  placeholders: RemediationPlaceholder[];
  /** Set when the resource is managed by Terraform; see {@link IacRemediationHint}. */
  iac: IacRemediationHint | null;
}
