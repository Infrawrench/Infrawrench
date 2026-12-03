/** The `terraform` review point. What the change does to infrastructure, read from its Terraform plan. */
import { listTerraformRuns } from "../../db/automation";
import type { ReviewPoint } from "./types";

export const terraform: ReviewPoint = {
  kind: "terraform",
  name: "Terraform",
  model: "claude-opus-5-5",
  effort: "medium",
  focus: `Your part: what this change does to infrastructure. Start with read_terraform_plan; if the change touches no Terraform and there is no plan, finish with no findings.

Look at what the plan would destroy or replace, most of all anything that holds data (databases, buckets, volumes, queues), and whether a replacement creates the new one before the old one goes. Look for exposure (open CIDR ranges, public buckets, permissions that widen), for encryption, backups or deletion protection being turned off, and for a plan that does more than the code change suggests.
For cost, say what changes that the bill follows: a larger instance class, more instances, more storage, a tier change. You have no prices, so describe the change and do not state amounts.`,
  // Asked only when there is a plan to read, and a fork never has one.
  applies: async ({ found }, fork) => {
    if (fork) return false;
    const plans = await listTerraformRuns(found.pull.repositoryId, {
      pull: found.thread.number,
      kind: "plan",
      limit: 1,
    });
    return plans.items.length > 0;
  },
};
