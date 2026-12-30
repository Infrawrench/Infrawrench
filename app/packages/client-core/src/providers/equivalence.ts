/**
 * Which sizing dimension a field carries.
 *
 * - `instance-type`: the provider's size id (`m7i.large`, `cx22`,
 *   `db-s-2vcpu-4gb`). The host resolves it to vCPUs and memory through the
 *   price catalog or the create form's size picker, so the field must hold
 *   the same ids the size picker offers.
 * - `vcpus`, `memory-gb`, `memory-mb`, `gpu-count`: the capacity itself, for
 *   types that store it directly rather than as a size id.
 * - `gpu-model`: the GPU's model name (`NVIDIA H100`).
 * - `disk-gb`, `disk-mb`: provisioned storage (a volume's size, a
 *   database's allocated storage).
 * - `node-count`: how many units the resource runs (nodes, replicas,
 *   instances). Absent means one.
 * - `region`: the provider location the resource runs in.
 */
export type SizingRole =
  | "instance-type"
  | "vcpus"
  | "memory-gb"
  | "memory-mb"
  | "gpu-count"
  | "gpu-model"
  | "disk-gb"
  | "disk-mb"
  | "node-count"
  | "region";
