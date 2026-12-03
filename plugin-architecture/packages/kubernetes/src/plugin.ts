import { defineCredentials, definePlugin } from "@infrawrench/plugin-base";
import { attempt } from "@infrawrench/plugin-base/effect";
import type {
  PluginManifest,
  ResourceTypeDefinition,
  CredentialsOf,
} from "@infrawrench/plugin-base";
import { KubernetesClient } from "./client.js";
import { peerPaneResource } from "./peer-groups.js";
import { MAX_LABEL_KEYS } from "./cost-labels.js";
import { serverKubeconfigError } from "./kubeconfig-policy.js";
import { KubernetesClusterResourceType } from "./resources/k8s-cluster.js";
import { NamespaceResourceType } from "./resources/namespace.js";
import { NodeResourceType } from "./resources/node.js";
import { PodResourceType } from "./resources/pod.js";
import { DeploymentResourceType } from "./resources/deployment.js";
import { ServiceResourceType } from "./resources/service.js";
import { StatefulSetResourceType } from "./resources/statefulset.js";
import { DaemonSetResourceType } from "./resources/daemonset.js";
import { JobResourceType } from "./resources/job.js";
import { CronJobResourceType } from "./resources/cronjob.js";
import { CertificateResourceType } from "./resources/certificate.js";
import { IngressResourceType } from "./resources/ingress.js";
import { ConfigMapResourceType } from "./resources/configmap.js";
import { SecretResourceType } from "./resources/secret.js";
import { KUBERNETES_NETWORK_FLOW_CAPABILITY } from "./network-flows.js";
import { KUBERNETES_JIT_ACCESS } from "./jit-access.js";
import { KUBECTL } from "./ci-credential.js";
import { KUBERNETES_CI_EXECUTOR } from "./ci-executor.js";
import { KUBERNETES_DEPLOY_TARGET } from "./deploy-deployment.js";

export const manifest = {
  id: "kubernetes",
  egressHosts: [],
  displayName: "Kubernetes",
  logoSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <rect width="100" height="100" rx="12" fill="#326CE5"/>
    <g transform="translate(12,12) scale(3.167)" fill="white">
      <path d="M10.204 14.35l.007.01-.999 2.413a5.171 5.171 0 0 1-2.075-2.597l2.578-.437.004.005a.44.44 0 0 1 .484.606zm-.833-2.129a.44.44 0 0 0 .173-.756l.002-.011L7.585 9.7a5.143 5.143 0 0 0-.73 3.255l2.514-.725.002-.009zm1.145-1.98a.44.44 0 0 0 .699-.337l.01-.005.15-2.62a5.144 5.144 0 0 0-3.01 1.442l2.147 1.523.004-.002zm.76 2.75l.723.349.722-.347.18-.78-.5-.623h-.804l-.5.623.179.779zm1.5-3.095a.44.44 0 0 0 .7.336l.008.003 2.134-1.513a5.188 5.188 0 0 0-2.992-1.442l.148 2.615.002.001zm10.876 5.97l-5.773 7.181a1.6 1.6 0 0 1-1.248.594l-9.261.003a1.6 1.6 0 0 1-1.247-.596l-5.776-7.18a1.583 1.583 0 0 1-.307-1.34L2.1 5.573c.108-.47.425-.864.863-1.073L11.305.513a1.606 1.606 0 0 1 1.385 0l8.345 3.985c.438.209.755.604.863 1.073l2.062 8.955c.108.47-.005.963-.308 1.34zm-3.289-2.057c-.042-.01-.103-.026-.145-.034-.174-.033-.315-.025-.479-.038-.35-.037-.638-.067-.895-.148-.105-.04-.18-.165-.216-.216l-.201-.059a6.45 6.45 0 0 0-.105-2.332 6.465 6.465 0 0 0-.936-2.163c.052-.047.15-.133.177-.159.008-.09.001-.183.094-.282.197-.185.444-.338.743-.522.142-.084.273-.137.415-.242.032-.024.076-.062.11-.089.24-.191.295-.52.123-.736-.172-.216-.506-.236-.745-.045-.034.027-.08.062-.111.088-.134.116-.217.23-.33.35-.246.25-.45.458-.673.609-.097.056-.239.037-.303.033l-.19.135a6.545 6.545 0 0 0-4.146-2.003l-.012-.223c-.065-.062-.143-.115-.163-.25-.022-.268.015-.557.057-.905.023-.163.061-.298.068-.475.001-.04-.001-.099-.001-.142 0-.306-.224-.555-.5-.555-.275 0-.499.249-.499.555l.001.014c0 .041-.002.092 0 .128.006.177.044.312.067.475.042.348.078.637.056.906a.545.545 0 0 1-.162.258l-.012.211a6.424 6.424 0 0 0-4.166 2.003 8.373 8.373 0 0 1-.18-.128c-.09.012-.18.04-.297-.029-.223-.15-.427-.358-.673-.608-.113-.12-.195-.234-.329-.349-.03-.026-.077-.062-.111-.088a.594.594 0 0 0-.348-.132.481.481 0 0 0-.398.176c-.172.216-.117.546.123.737l.007.005.104.083c.142.105.272.159.414.242.299.185.546.338.743.522.076.082.09.226.1.288l.16.143a6.462 6.462 0 0 0-1.02 4.506l-.208.06c-.055.072-.133.184-.215.217-.257.081-.546.11-.895.147-.164.014-.305.006-.48.039-.037.007-.09.02-.133.03l-.004.002-.007.002c-.295.071-.484.342-.423.608.061.267.349.429.645.365l.007-.001.01-.003.129-.029c.17-.046.294-.113.448-.172.33-.118.604-.217.87-.256.112-.009.23.069.288.101l.217-.037a6.5 6.5 0 0 0 2.88 3.596l-.09.218c.033.084.069.199.044.282-.097.252-.263.517-.452.813-.091.136-.185.242-.268.399-.02.037-.045.095-.064.134-.128.275-.034.591.213.71.248.12.556-.007.69-.282v-.002c.02-.039.046-.09.062-.127.07-.162.094-.301.144-.458.132-.332.205-.68.387-.897.05-.06.13-.082.215-.105l.113-.205a6.453 6.453 0 0 0 4.609.012l.106.192c.086.028.18.042.256.155.136.232.229.507.342.84.05.156.074.295.145.457.016.037.043.09.062.129.133.276.442.402.69.282.247-.118.341-.435.213-.71-.02-.039-.045-.096-.065-.134-.083-.156-.177-.261-.268-.398-.19-.296-.346-.541-.443-.793-.04-.13.007-.21.038-.294-.018-.022-.059-.144-.083-.202a6.499 6.499 0 0 0 2.88-3.622c.064.01.176.03.213.038.075-.05.144-.114.28-.104.266.039.54.138.87.256.154.06.277.128.448.173.036.01.088.019.13.028l.009.003.007.001c.297.064.584-.098.645-.365.06-.266-.128-.537-.423-.608zM16.4 9.701l-1.95 1.746v.005a.44.44 0 0 0 .173.757l.003.01 2.526.728a5.199 5.199 0 0 0-.108-1.674A5.208 5.208 0 0 0 16.4 9.7zm-4.013 5.325a.437.437 0 0 0-.404-.232.44.44 0 0 0-.372.233h-.002l-1.268 2.292a5.164 5.164 0 0 0 3.326.003l-1.27-2.296h-.01zm1.888-1.293a.44.44 0 0 0-.27.036.44.44 0 0 0-.214.572l-.003.004 1.01 2.438a5.15 5.15 0 0 0 2.081-2.615l-2.6-.44-.004.005z"/>
    </g>
  </svg>`,
  peerPlugins: ["digitalocean"],
  supportsSecretImport: true,
  kubernetesDriver: {
    driver: "kubernetes",
    credentialKey: "kubeconfig",
  },
  credentialFields: defineCredentials([
    {
      key: "kubeconfig",
      tunnel: "kubeconfig",
      label: "Kubeconfig",
      description:
        "Paste the contents of your kubeconfig YAML, or link this to a DOKS cluster after adding.",
      sensitive: true,
      multiline: true,
      placeholder: "apiVersion: v1\nkind: Config\n...",
    },
    {
      key: "nodeHourlyRates",
      label: "Cluster hourly rates",
      description:
        "Optional. Hourly prices used to derive workload costs. Clusters opened from their cloud " +
        "account get node prices automatically. Otherwise list instance types: " +
        "s-2vcpu-4gb=0.0357, m5.large=0.096. Other keys: controlPlane=0.10 (flat fee), " +
        "loadBalancer=0.0149 (per LoadBalancer Service), storage/*=0.10 or storage/gp3=0.08 " +
        "(per GiB-month), network/cross_zone=0.01 and network/internet_egress=0.09 (per GB), " +
        "gpu/a100-80gb=3.93 or gpu/*=2.50 (per GPU hour). Left blank, capacity and efficiency " +
        "are still shown without cost.",
      sensitive: false,
      optional: true,
      multiline: true,
      placeholder:
        "s-2vcpu-4gb=0.0357, m5.large=0.096\ncontrolPlane=0.10, loadBalancer=0.0149, storage/*=0.10",
    },
    {
      key: "gpuMetricsSource",
      label: "GPU metrics source",
      description:
        "Optional. Where GPU utilization comes from, for idle-GPU cost and GPU right-sizing. " +
        "Left blank, the cluster's Prometheus is found automatically (or the NVIDIA DCGM " +
        "exporter pods are sampled directly). Set it to namespace/service:port to name a " +
        "Prometheus that scrapes the DCGM or AMD exporter, or to none to turn GPU metrics off.",
      sensitive: false,
      optional: true,
      placeholder: "monitoring/prometheus-operated:9090",
    },
    {
      key: "costNodeLabelKeys",
      label: "Node labels for cost",
      description:
        "Optional. Which node labels become cost dimensions, so spend can be grouped and " +
        "filtered by them (for example by team, or by a label your autoscaler sets). Instance " +
        "type, zone, node pool and spot or on-demand capacity are always recorded. Left blank, " +
        "the standard topology labels plus team, owner, environment and cost-center are used " +
        "where your nodes have them. Pick up to 20; choose none to record no extra labels.",
      sensitive: false,
      optional: true,
      providerOptions: {
        dependsOn: ["kubeconfig"],
        multiple: true,
        emptyLabel: "Default labels",
      },
    },
    {
      key: "costPodLabelKeys",
      label: "Pod labels for cost",
      description:
        "Optional. Which pod labels become cost dimensions on workload compute and GPU cost, " +
        "so Kubernetes efficiency reports and cost graphs can be grouped and filtered by " +
        "them. Labels a controller sets per pod or per rollout (pod-template-hash and the " +
        "like) are never recorded. Left blank, the standard app.kubernetes.io labels plus app, " +
        "team, owner, environment and cost-center are used where your pods have them. Pick up " +
        "to 20; choose none to record no extra labels.",
      sensitive: false,
      optional: true,
      providerOptions: {
        dependsOn: ["kubeconfig"],
        multiple: true,
        emptyLabel: "Default labels",
      },
    },
    {
      key: "costPvcLabelKeys",
      label: "Volume labels for cost",
      description:
        "Optional. Which PersistentVolumeClaim labels become cost dimensions on volume cost. " +
        "Storage class is always recorded. Left blank, the standard app.kubernetes.io labels " +
        "plus team, owner, environment and cost-center are used where your claims have them. " +
        "Pick up to 20; choose none to record no extra labels.",
      sensitive: false,
      optional: true,
      providerOptions: {
        dependsOn: ["kubeconfig"],
        multiple: true,
        emptyLabel: "Default labels",
      },
    },
    {
      key: "hostingRegistry",
      label: "Hosting registry",
      description:
        "Optional. Where Hosting pushes each release's image for the cluster to pull: one of " +
        "the registries the cluster already has a pull secret for. The secret's credentials " +
        "must be allowed to push.",
      sensitive: false,
      optional: true,
      providerOptions: { dependsOn: ["kubeconfig"], emptyLabel: "None" },
    },
    {
      key: "hostingDomain",
      label: "Hosting domain",
      description:
        "Optional. Hosting serves each release at <release>.<domain> through your ingress " +
        "controller, which needs a wildcard DNS record for the domain and a default " +
        "certificate covering it. Offered from the wildcard hosts your Ingresses already serve.",
      sensitive: false,
      optional: true,
      providerOptions: { dependsOn: ["kubeconfig"], emptyLabel: "None" },
    },
  ]),
  /**
   * Kubernetes has no billing API. What this reports is a DERIVED allocation:
   * node price x each pod's share of the node, rolled up by namespace and
   * workload; plus each PersistentVolumeClaim charged to the workload that
   * mounts it and each LoadBalancer Service to the workload behind its
   * selector; plus explicit idle, system-reserved, control-plane and
   * unattached-volume buckets for the money that belongs to no tenant. GPU
   * nodes carve a GPU share off the node price, charged by GPU requests
   * (`kubernetes-gpu`), with unrequested GPUs as `kubernetes-gpu-idle`. The
   * real money is invoiced to the cloud account that owns the nodes: summing
   * both accounts double-counts.
   *
   * Network transfer is deliberately absent from these rows: it is reported
   * through `networkFlows` below, into the network-flow store, because those
   * figures re-cut the cloud's own data-transfer line and the cost store must
   * never hold two opinions of the same bytes.
   *
   * `maxHistoryDays: 1` because a cluster cannot be asked what ran last
   * Tuesday: `/api/v1/pods` describes right now and nothing else. Each daily
   * pass appends one honest snapshot rather than backfilling a year of
   * fiction. `restatementDays: 1` for the same reason: there is nothing to
   * restate.
   */
  costs: {
    focus: { default: { category: "Compute", subcategory: "Containers" } },
    dimensions: ["service", "region", "resource", "tag"],
    maxHistoryDays: 1,
    restatementDays: 1,
  },
  // ResourceQuota objects, read with one `GET /api/v1/resourcequotas` across
  // all namespaces. Needs `list` on `resourcequotas` cluster-wide.
  //
  // The only provider here whose quota model is native rather than adapted:
  // `status.hard` and `status.used` are already the contract's `limit` and
  // `used` over the same unit. Not `partial`: this is every ResourceQuota in
  // the cluster. `label: "Resource quotas"` is the object's own name, which is
  // what the user will `kubectl get`.
  quotas: {
    label: "Resource quotas",
    increaseUrl: "https://kubernetes.io/docs/concepts/policy/resource-quotas/",
  },
  // Pod-level network attribution by traffic class. Re-cuts node traffic the
  // cloud account's flow logs may already count, so `recut` keeps it out of
  // every org-wide total. See `network-flows.ts`.
  networkFlows: KUBERNETES_NETWORK_FLOW_CAPABILITY,
  // Just-in-time access: one RoleBinding / ClusterRoleBinding per grant,
  // deleted when the window ends. See `jit-access.ts`.
  jitAccess: KUBERNETES_JIT_ACCESS,
  // Lend the cluster to a CI job (`connections:` in a pipeline): a
  // self-contained kubeconfig for one context. See `ci-credential.ts`.
  // CI jobs as a batch/v1 Job per job in a namespace (`cloud: kubernetes/cluster`),
  // with no service account token mounted. Needs create, get, list and
  // delete on jobs.batch in that namespace. See `ci-executor.ts`.
  ciExecutor: KUBERNETES_CI_EXECUTOR,
  // Hosting can run services as a Deployment per release (deploy-deployment.ts),
  // pushed to `hostingRegistry` and served on `hostingDomain`.
  deployTarget: KUBERNETES_DEPLOY_TARGET,
  ciCredential: {
    description:
      "A kubeconfig for this cluster in /root/.kube, named after the connection, with KUBECONFIG and KUBE_CONFIG_PATH pointing at it: kubectl reads the first, Terraform's Kubernetes and Helm providers the second. A service account token is swapped for a short-lived one where the cluster allows it.",
    shortLived: false,
    namespaces: true,
    tools: [KUBECTL],
  },
} satisfies PluginManifest;

export type Credentials = CredentialsOf<typeof manifest>;

const resourceTypes: ResourceTypeDefinition[] = [
  KubernetesClusterResourceType,
  NamespaceResourceType,
  NodeResourceType,
  PodResourceType,
  DeploymentResourceType,
  ServiceResourceType,
  StatefulSetResourceType,
  DaemonSetResourceType,
  JobResourceType,
  CronJobResourceType,
  IngressResourceType,
  ConfigMapResourceType,
  SecretResourceType,
  CertificateResourceType,
];

export const plugin = definePlugin({
  manifest,
  resourceTypes,
  createClient: (credentials, services) => new KubernetesClient(credentials, services),
  peerPaneResource,
  testCredentials: {
    kubeconfig: "apiVersion: v1\nkind: Config\nclusters: []\ncontexts: []\nusers: []",
  },
  /**
   * The cost label-key pickers: the label keys actually present on the
   * cluster's nodes or claims, most common first, so nobody has to run
   * `kubectl get nodes --show-labels` to fill the field in.
   */
  listCredentialOptions(fieldKey, credentials, services) {
    return attempt(async () => {
      if (fieldKey === "hostingRegistry" || fieldKey === "hostingDomain") {
        if (!credentials["kubeconfig"]) throw new Error("Paste the kubeconfig first.");
        const client = new KubernetesClient(credentials, services);
        return fieldKey === "hostingRegistry"
          ? client.listHostingRegistryOptions()
          : client.listHostingDomainOptions();
      }
      const kind =
        fieldKey === "costNodeLabelKeys"
          ? "node"
          : fieldKey === "costPvcLabelKeys"
            ? "pvc"
            : fieldKey === "costPodLabelKeys"
              ? "pod"
              : null;
      if (!kind) throw new Error(`Kubernetes plugin: no options for "${fieldKey}"`);
      if (!credentials["kubeconfig"]) throw new Error("Paste the kubeconfig first.");
      const client = new KubernetesClient(credentials, services);
      const options = await client.listLabelKeyOptions(kind);
      return [
        {
          id: "none",
          label: "none",
          description: `Record no extra labels (up to ${MAX_LABEL_KEYS} may be picked otherwise)`,
        },
        ...options,
      ];
    });
  },
  validateServerCredentials: (credentials) => {
    const kubeconfig = credentials["kubeconfig"];
    return kubeconfig ? serverKubeconfigError(kubeconfig) : null;
  },
});
