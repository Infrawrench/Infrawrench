/**
 * The vulnerability contract: known CVEs (and GHSA / vendor advisories) the
 * provider's own scanner has found in an image, a package, a repository or a
 * host, normalised so the host can join them to what is actually running.
 *
 * This is deliberately not part of the posture contract. Posture rules are
 * declarations evaluated over already-synced fields and never call the
 * provider; a vulnerability finding is a *scan result* the provider computes
 * and we can only read, so it needs credentials, a pass of its own and storage.
 *
 * The differentiator is the join, not the list. Every scanner already shows its
 * own findings; what none of them can say is "this critical CVE is in an image
 * used by 3 running pods and 1 Lambda", because the scanner and the runtime
 * are different accounts on different providers. The plugin's half of that join
 * is {@link VulnerabilityArtifact}: say precisely *what* is affected (an image
 * repository and digest, a resource's provider-native id) and the host matches
 * it against every synced resource whose type declares
 * {@link RunningImageDeclaration}.
 *
 * **Every fact here is the scanner's own.** A plugin must never infer a
 * severity from a CVE id, invent a fixed version, or call an advisory "fixed"
 * because a newer package exists. Absent is a first-class answer
 * (`fixAvailable` undefined renders "unknown"), and an unknown that renders as
 * "no fix" is a lie in the direction that makes someone stop looking.
 */

/**
 * Normalised severity. `unknown` exists because several scanners report
 * `UNTRIAGED` / `NOT_AVAILABLE` / no rating at all, and folding those into
 * `low` would hide a CVE nobody has scored yet.
 */
export type VulnerabilitySeverity = "critical" | "high" | "medium" | "low" | "unknown";

/**
 * What kind of thing the finding is about.
 *
 * - `image`: a container image in a registry. `name` is the repository
 *   reference *without* tag or digest (`123.dkr.ecr.us-east-1.amazonaws.com/api`,
 *   `docker.io/library/nginx`); `digest` the manifest digest when known.
 * - `function`: a serverless function scanned as code (Lambda standard
 *   scanning). Join through `resourceExternalId`.
 * - `host`: a VM or node scanned by an agent (Inspector EC2, Defender for
 *   Servers). Join through `resourceExternalId`.
 * - `repository`: a source repository (Dependabot, GitLab). Never "running"
 *   by itself; it matters for the inventory, and for a later join to what
 *   that repository deploys.
 * - `package`: a package in an artifact store (JFrog) that is not an image.
 */
export type VulnerabilityArtifactKind = "image" | "function" | "host" | "repository" | "package";

/**
 * Declared on a resource type whose synced instances *run* container images:
 * Kubernetes workloads and pods, ECS tasks, Lambda container functions, Cloud
 * Run services, Container Apps. Names the already-synced fields holding image
 * references; the host parses them and matches findings by digest first, then
 * by repository + tag. Never an extra provider call.
 */
export interface RunningImageDeclaration {
  /**
   * Fields holding image references (`repo:tag`, `repo@sha256:…`). A field may
   * hold several, separated by commas, whitespace or newlines.
   */
  imageKeys: string[];
  /**
   * Fields holding resolved digests for the images above (Kubernetes
   * `status.containerStatuses[].imageID`, ECS `containers[].imageDigest`).
   * Either a bare `sha256:…` or a full `repo@sha256:…`; same separators.
   */
  digestKeys?: string[];
  /**
   * Field telling whether the instance is running now. Absent = every synced
   * instance counts as running (a Deployment, a Cloud Run service).
   */
  runningKey?: string;
  /** Values of `runningKey` (case-insensitive) that mean running. Required with `runningKey`. */
  runningValues?: string[];
}
