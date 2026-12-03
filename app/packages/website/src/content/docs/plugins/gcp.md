---
title: Google Cloud
description: Manage Compute Engine, GKE, Cloud SQL, App Engine, BigQuery, and GCS.
sidebar_order: 3
---

Connect a Google Cloud project to work with its VMs, clusters, databases, storage, AI models and costs from one place.

## What you can manage

- **Projects**: the GCP projects your service account key can see, so you pick a project from a list instead of typing its ID.
- **Compute**: Compute Engine VM instances.
- **Kubernetes**: GKE clusters (see the [Kubernetes plugin](./kubernetes.md)).
- **Databases**: Cloud SQL (Postgres, MySQL), AlloyDB (you pick the PostgreSQL version, 14 to 18, when you create it), and Memorystore for Redis, Memcached and **Valkey**.
- **Analytics**: BigQuery datasets and tables.
- **App hosting**: App Engine services, Cloud Run services and **Cloud Run jobs**.
- **Storage**: Cloud Storage buckets and Filestore instances.
- **TLS and certificates**: Compute Engine SSL certificates and **SSL policies** (global and regional), **Certificate Manager certificates** in every location, and Certificate Authority Service **CA pools** and **certificate authorities**.
- **AI/ML**: Vertex AI endpoints and a curated list of Vertex AI Gemini chat models (Gemini 3.8, 3.7, 3.6 and 3.5 Flash, 3.5 and 3.1 Flash-Lite, the Gemini 3.1 Pro and 3 Flash previews, and Gemini 2.5).

Region pickers list every public Google Cloud region, including Mexico (`northamerica-south1`), Stockholm (`europe-north2`) and Bangkok (`asia-southeast3`). If a service isn't offered in the region you pick, you'll get an error naming the region. The VM image picker includes Debian 13 (Trixie).

## Connect an account

Paste a **Service account key (JSON)**. To get one, go to GCP Console > IAM & Admin > Service Accounts > Keys > Add key. The service account needs the Viewer role (or equivalent read permissions) on the project, plus any roles for the resources you want to manage (Compute Admin, Cloud SQL Admin, and so on).

You can also set a **Project ID** to override the project in the key. Leave it blank to use the project from the key file.

![GCP Add-account form with service account JSON textarea and optional project ID field](https://agent-assets.infrawrench.com/docs-screenshots/plugins/gcp/add-account.png)

### Check permissions and use a least-privilege role

The add-account form, and **Check credentials** on the account page, test what your service account can do. See [Credential preflight](../core-concepts/credential-preflight.md). It checks:

- **Resource inventory**: a sample of the list permissions Infrawrench uses: `compute.instances.list`, `storage.buckets.list`, `container.clusters.list`, `cloudsql.instances.list`, `run.services.list`, `pubsub.topics.list`, `bigquery.datasets.get`, `secretmanager.secrets.list`.
- **Metrics and dashboards**: `monitoring.timeSeries.list` for the Metrics tabs and `logging.logEntries.list` for the Logs tabs.
- **[Idle resource findings](../features/idle-resources.md)**: `monitoring.timeSeries.list`, used to flag idle GKE clusters and Cloud NAT gateways.
- **Cost reporting**: `bigquery.jobs.create` and `bigquery.tables.getData`, plus the **Billing export table** field must be set. If it isn't, the checklist points you to the [billing export setup](https://cloud.google.com/billing/docs/how-to/export-data-bigquery).

The generator gives you a custom role definition in YAML. Create it with `gcloud iam roles create infrawrench --project=YOUR_PROJECT --file=role.yaml` and grant it to the service account instead of the broad Viewer role. For cost reporting, also grant the role (or **BigQuery Data Viewer**) on the billing export dataset itself.

### Enable each service's API

Google Cloud turns every API off by default in each project. If an API has never been enabled, Google returns a permission error instead of an empty list. So a project that only uses Compute Engine will show sync errors for Cloud SQL, Spanner, Cloud Run, Secret Manager and others until you enable those APIs, even though there's nothing there.

You'll see a message like this:

> The Cloud SQL Admin API (sqladmin.googleapis.com) is not enabled for project my-project. Enable it at https://console.cloud.google.com/apis/library/sqladmin.googleapis.com?project=my-project, it can take a few minutes to take effect.

Follow the link and click **Enable** for each service you want listed, or leave the rest off and ignore the warnings. Enabling an API you don't use costs nothing on its own.

## What you can do

- **SSH terminal** on Compute Engine VMs. Infrawrench adds your chosen SSH key to the instance metadata.
- **SQL editor** on Cloud SQL (Postgres, MySQL, SQL Server). It connects directly to the instance's public IP with the root password (see [Connect to Cloud SQL](#connect-to-cloud-sql)).
- **File browser** on GCS buckets.
- **Secret export to K8s** for Cloud SQL and GCS (including exporting a service account key as a secret).
- **Gemini Playground** on Vertex AI Gemini models. Open any model under **AI/ML** and use the **Playground** tab to chat with it. Replies stream in as they're written, and the whole conversation is sent on each turn. Requests use Vertex AI's `global` endpoint, which serves every model in the list (the Gemini 3.x previews are only available there). The service account needs the **Vertex AI User** role (`roles/aiplatform.user`), and the Vertex AI API must be enabled on the project.
- **Send test messages** to Pub/Sub topics and Cloud Tasks queues from the **Publish** or **Create task** tab on the detail page. See [Send test messages](../features/send-test-message.md). The service account needs `roles/pubsub.publisher` and `roles/cloudtasks.enqueuer` respectively.

![GCP Gemini model detail page with the Playground tab open, showing a streamed assistant reply](https://agent-assets.infrawrench.com/docs-screenshots/plugins/gcp/gemini-playground.png)

## Run Cloud Run jobs

Cloud Run jobs run containers to completion instead of serving requests. Each job shows its image, task count, parallelism, retries, task timeout and the status of its latest execution.

- **Execute** on the detail page starts a new execution with the job's settings. While the latest execution is pending or running, **Cancel execution** stops it.
- The **Executions** tab lists the 20 most recent executions with their status, tasks succeeded, and start and finish times.
- **Logs** shows the job's `cloud_run_job` entries from Cloud Logging. **Metrics** charts completed and running executions and task attempts, p95 CPU and memory utilization, and billable instance time.
- **Create** asks for a name, region (from Cloud Run's region list), container image, tasks, parallelism, retries, timeout, CPU, memory and an optional service account from a picker.
- **Edit** changes the image, task count, parallelism, retries and timeout. Only those values change, so environment variables, secrets and volumes you set elsewhere are kept.

The service account needs `run.jobs.list` to list jobs, `roles/run.developer` to create, edit or delete them, and `run.jobs.run` (in `roles/run.invoker`) to execute them.

![Cloud Run job detail page with the Execute header action and the Executions tab listing recent runs](https://agent-assets.infrawrench.com/docs-screenshots/plugins/gcp/cloud-run-job-executions.png)

## Manage Memorystore for Valkey

Valkey instances, with cluster mode on or off, show their node type, shard and replica counts, engine version, authentication and in-transit encryption settings. The detail page shows the endpoint clients connect to (and the reader endpoint for cluster-mode-disabled instances with replicas). You can export the **Host**, **Port** and **Valkey URL** outputs as secrets. The URL uses `rediss://` when in-transit encryption is on.

- **Create** asks for the instance ID, region, VPC network (from a picker), mode, shard count (cluster mode only), replicas, node type (every type from shared-core-nano to highmem-2xlarge, with its vCPU and memory), Valkey version (9.1 is in Preview), authentication, in-transit encryption and deletion protection. The network needs a [service connection policy](https://cloud.google.com/memorystore/docs/valkey/networking) for Memorystore in that region before you can create the instance.
- **Edit** scales the node type, shard count and replicas per shard, upgrades the Valkey version, and turns deletion protection on or off. Only the fields you change are sent. Cluster-mode-disabled instances always keep exactly one shard.
- **Metrics** charts CPU and memory utilization (average and busiest node), used memory, connected clients, commands, keys, keyspace hits and misses, evicted keys, and network in and out.

Listing needs `memorystore.instances.list` (in `roles/memorystore.viewer`). Creating and editing need `roles/memorystore.admin`.

## Manage SSL policies

An SSL policy sets which TLS versions, cipher suites and key exchange a load balancer offers to clients. Global and regional policies are listed together, with the region in the **Scope** column.

- **Create** a policy by picking its scope (global or a region), profile (Compatible, Modern, Restricted or FIPS 202205), minimum TLS version and post-quantum key exchange setting. Google only accepts a minimum of TLS 1.3 with the Restricted profile, and the FIPS 202205 profile needs a minimum of TLS 1.2.
- **Edit** the profile, minimum TLS version, post-quantum key exchange and description. The name and scope are fixed.
- **Delete** a policy that no target proxy uses. Google refuses to delete one that is still attached.

**Post-Quantum Key Exchange** controls the hybrid `X25519MLKEM768` key exchange. `DEFAULT` and `ENABLED` both offer it to clients that support it over TLS 1.3. `DEFERRED` keeps it off until October 2027, after which Google turns it on for every policy. A load balancer with no policy attached behaves like `DEFAULT`.

A policy with a `CUSTOM` profile is listed with its cipher suites, but the cipher list itself is edited in the Google Cloud console. Creating, editing and deleting need the `compute.sslPolicies.create`, `update` and `delete` permissions (the **Compute Security Admin** role has them); the read-only role only lists.

## Certificates and certificate authorities

- **Certificate Manager certificates** show their type (Google-managed, self-managed or managed identity), state, scope, domains, expiry and whether anything uses them. You can delete one that is not in use (`certificatemanager.certs.delete`). Expiry dates feed the [expiry radar](../features/expiry-radar.md).
- **CA pools** show their tier, the key types they accept in certificate requests, the maximum certificate lifetime and whether they publish the CA certificate and CRL.
- **Certificate authorities** are listed under their pool with type (root or subordinate), state, key algorithm, lifetime and the expiry of the CA certificate. A soft-deleted CA stays listed in the `DELETED` state until Google purges it. Pools and CAs are read-only here.

Infrawrench stores the key algorithm of each certificate and never the certificate or any key. The Certificate Manager API (`certificatemanager.googleapis.com`) and the Certificate Authority Service API (`privateca.googleapis.com`) are off in most projects, so [enable them](#enable-each-services-api) in a project that uses them. The generated least-privilege role includes the list permissions (`compute.sslPolicies.list`, `certificatemanager.certs.list`, `privateca.caPools.list`, `privateca.certificateAuthorities.list`).

## Metrics and logs

The **Metrics** tab reads Cloud Monitoring and the **Logs** tab reads Cloud Logging, both for the resource you're looking at. Each chart shows the whole resource as one line, rather than one slice of it (one response code or one storage class, for example). Counters are shown as per-second rates, latency is the 95th percentile, and utilization is 0 to 100 percent. Longer time ranges are averaged into wider steps so a 30-day view stays readable.

| Resource                             | Metrics                                                                                                                                                                                                                                                                             | Logs                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Compute Engine VM                    | CPU, network sent and received, disk read and write bytes and operations, memory used (e2 machine types only), fullest disk partition (needs the Ops Agent)                                                                                                                         | Serial console, guest and Ops Agent logs            |
| GKE cluster                          | Node count, node CPU (allocatable), CPU cores in use, memory used, node network, container restarts                                                                                                                                                                                 | Container, pod, node and cluster audit logs         |
| Cloud SQL                            | CPU, memory and disk utilization, disk used, disk used against the automatic storage increase limit, connections (MySQL and SQL Server, or PostgreSQL backends), MySQL connections against `max_connections`, disk IO, network, MySQL queries, PostgreSQL transactions, replica lag | Database and audit logs                             |
| AlloyDB instance                     | CPU, available memory, connections, connections per node against the per-node limit, new connections, transactions                                                                                                                                                                  |                                                     |
| Cloud Run service and Cloud Function | Request rate, 5xx responses, p95 latency, instances, p95 CPU and memory, network, p95 startup latency, billable instance time                                                                                                                                                       | Revision logs                                       |
| Cloud Run job                        | See [Run Cloud Run jobs](#run-cloud-run-jobs)                                                                                                                                                                                                                                       | Job logs                                            |
| App Engine service                   | Responses, p95 latency, instances, estimated billed instances, memory, network                                                                                                                                                                                                      | `gae_app` logs for the service                      |
| Cloud Storage bucket                 | Total bytes and object count (including noncurrent and soft-deleted objects; measured once a day), API requests, bytes sent and received                                                                                                                                            |                                                     |
| BigQuery dataset                     | Stored bytes, table count, uploaded bytes                                                                                                                                                                                                                                           |                                                     |
| Spanner instance                     | CPU, storage used, storage utilization, nodes, processing units, sessions, API requests, p95 request latency                                                                                                                                                                        |                                                     |
| Bigtable instance                    | CPU load and storage utilization of the busiest cluster, nodes, data stored, requests, errors, p95 server latency, bytes in and out                                                                                                                                                 |                                                     |
| Filestore instance                   | Used space, free space, read and write operations and bytes, read and write latency (not on Basic tier)                                                                                                                                                                             |                                                     |
| Memorystore for Redis                | CPU in use, memory usage, connected clients, commands, cache hit ratio, keys, evicted keys, network traffic                                                                                                                                                                         |                                                     |
| Memorystore for Memcached            | CPU, hit ratio, items, active connections, operations, evictions, bytes in and out                                                                                                                                                                                                  |                                                     |
| Memorystore for Valkey               | See [Manage Memorystore for Valkey](#manage-memorystore-for-valkey)                                                                                                                                                                                                                 |                                                     |
| Pub/Sub topic                        | Publish requests, p95 publish latency, byte cost, retained messages and bytes, oldest retained message age                                                                                                                                                                          |                                                     |
| Pub/Sub subscription                 | Undelivered messages, backlog size, oldest unacked age, sent and acked messages, p95 ack latency, pull and push requests, dead-lettered messages                                                                                                                                    |                                                     |
| Cloud Tasks queue                    | Queue depth, task attempts, p95 attempt delay, API requests                                                                                                                                                                                                                         | Queue logs                                          |
| Cloud Scheduler job                  |                                                                                                                                                                                                                                                                                     | Attempt logs                                        |
| Workflow                             | Started and finished executions, p95 execution time, execution backlog, internal errors, I/O steps                                                                                                                                                                                  | Execution logs                                      |
| Dataflow job                         | vCPUs in use, system lag, data watermark lag, backlog, elements produced, total vCPU and memory time                                                                                                                                                                                | Job and worker logs                                 |
| Composer environment                 | Celery workers, unfinished and finished tasks, DAG bag size, DAG parse time, scheduler heartbeats, database CPU, database disk utilization, database connections against the limit                                                                                                  | Airflow logs                                        |
| Vertex AI endpoint                   | Predictions, errors, p95 prediction latency, replicas, CPU                                                                                                                                                                                                                          |                                                     |
| Backend service                      | Requests, 5xx responses, p95 backend and total latency, request and response bytes (external HTTP(S) load balancers)                                                                                                                                                                |                                                     |
| Cloud NAT                            | Port usage, open and new connections, bytes and packets sent and received, dropped packets                                                                                                                                                                                          |                                                     |
| Cloud Armor policy                   |                                                                                                                                                                                                                                                                                     | Requests the policy evaluated on its load balancers |

Charts only appear when Cloud Monitoring has data, so a service with no traffic in the time range shows fewer charts. The service account needs **Monitoring Viewer** (`roles/monitoring.viewer`) for metrics and **Logs Viewer** (`roles/logging.viewer`) for logs.

Capacity runway tracks a managed instance group's size against its autoscaler maximum. For resources pinned to a dashboard it also tracks Cloud SQL disk (against its size and its automatic increase limit) and connections (MySQL against `max_connections`, PostgreSQL against a `max_connections` flag); AlloyDB connections per node; Memorystore for Redis and Valkey memory; Spanner, Bigtable and Filestore storage; the fullest disk partition of a VM with the Ops Agent; a GKE cluster's nodes against its autoscaler maximum; Cloud Run service and Cloud Function instances against their maximum and p95 memory; Cloud NAT port usage against the ports each VM gets; a Pub/Sub subscription's oldest unacked message against its retention; and the Composer Airflow database's disk and connections.

## Idle resource findings

Once a day, Infrawrench checks your GKE clusters and Cloud NAT gateways and adds idle ones to [Potential savings](../features/idle-resources.md):

- **GKE clusters** are flagged when nothing ran outside the namespaces GKE manages (`kube-system`, `kube-public`, `kube-node-lease`, `gke-*`, `gmp-*`), or when the nodes averaged under 2% CPU. A Standard cluster with system metrics turned off can't be checked and is never flagged. The estimated saving is the $0.10 cluster-hour management fee plus the first node pool's nodes and boot disks at list price. One zonal or Autopilot cluster per billing account is covered by the free-tier credit. The fix is `gcloud container clusters delete`.
- **Cloud NAT gateways** are flagged when VMs are assigned to them but sent no traffic through them. These findings carry no estimate, because Cloud NAT bills per assigned VM and the VM count isn't available. The fix is `gcloud compute routers nats delete`.

Forwarding rules aren't checked. Unused static IPs are already flagged by the [orphan finder](../features/orphan-finder.md).

## Export to Terraform

[Eject to Terraform](../features/terraform-export.md) covers Cloud Storage buckets, VPC networks and subnets, GKE clusters, Pub/Sub topics, Cloud DNS zones, BigQuery datasets, Artifact Registry repositories, service accounts, Cloud Run jobs (`google_cloud_run_v2_job`; only the first container's image is exported) Memorystore for Valkey instances (`google_memorystore_instance`) and SSL policies (`google_compute_ssl_policy`, or `google_compute_region_ssl_policy` for a regional one; `post_quantum_key_exchange` is written when it is not `DEFAULT`).

## Connect to Cloud SQL

The PostgreSQL, MySQL and SQL Server tabs on a Cloud SQL instance connect directly to the instance's public IP, using the root password Infrawrench saved when the instance was created. To reach it from your machine:

1. Enable a public IP on the instance (Cloud SQL > your instance > Connections > Networking > Public IP). Instances you create from Infrawrench have this on by default, and the create form has the toggle.
2. Add your client IP (or `0.0.0.0/0` if you accept the risk) to **Authorized networks** on the same screen so Cloud SQL accepts the connection.

If the instance has no public IP, the tab explains your options: add a public IP, run Infrawrench inside the VPC, or set up Cloud VPN or IAP. Infrawrench doesn't tunnel through automatically.

## Just-in-time access

[Just-in-time access](../features/just-in-time-access.md) on Google Cloud gives the requester's Google account a project IAM binding with a **time-bound IAM Condition** (`request.time < timestamp("…")`), titled after the request. Google stops honouring the binding when the window ends. Infrawrench also removes it, and extending a grant updates the condition.

Each grant is its own conditional binding, so removing it never touches the person's existing, unconditional bindings for the same role. Google doesn't allow conditions on the basic roles (Owner, Editor, Viewer), so those aren't offered. Every predefined and custom role is. Google advises at most 100 conditional bindings per project policy, which limits how many grants can be live in one project at once.

The service account needs `resourcemanager.projects.getIamPolicy` and `resourcemanager.projects.setIamPolicy` on each target project (the Project IAM Admin role), `iam.roles.list` for the role picker, and `resourcemanager.projects.list` to offer projects other than its own.

## Run CI jobs

A Google Cloud connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job gets fresh compute in the job's `cloud.region` (`us-central1` when it names none), which is removed when the job ends:

| `cloud.kind` | Runs on                                            | Default `machine` | Default `image`                               |
| ------------ | -------------------------------------------------- | ----------------- | --------------------------------------------- |
| `vm`         | A Compute Engine instance on the `default` network | `e2-standard-2`   | Ubuntu 24.04                                  |
| `container`  | A Cloud Run job                                    | `2vcpu-4gb`       | `docker.io/library/buildpack-deps:noble-curl` |
| `build`      | A Cloud Build build, with Docker                   | `e2-standard-2`   | `gcr.io/cloud-builders/docker`                |

A Cloud Run `machine` is `<vCPUs>vcpu-<GiB>gb` with 1, 2, 4, 6 or 8 vCPUs. A Cloud Build `machine` is one of its machine types, such as `e2-highcpu-8`. A `vm` can have a GPU with `cloud.gpu`, such as `nvidia-l4:1`.

The job's compute holds no useful Google credentials. An instance gets no service account. Cloud Run and Cloud Build always run as some service account and hand its token to the job, so Infrawrench creates one named `infrawrench-ci-runner` with no roles, and jobs and builds run as it. Don't grant it any roles. Every job also stops on its own when its time is up: an instance is deleted by its maximum run duration, and a Cloud Run task and a build have their own timeouts. Builds don't write logs, since the job's log goes to Infrawrench.

Opting a connection in checks its permissions and names any that are missing:

- **`vm`**: `compute.instances.create`, `compute.disks.create`, `compute.subnetworks.use`, `compute.subnetworks.useExternalIp`, `compute.instances.setMetadata`, `compute.instances.setLabels`, `compute.regions.get`, `compute.zoneOperations.get`, `compute.instances.get`, `compute.instances.list` and `compute.instances.delete`.
- **`container`**: `run.jobs.create`, `run.jobs.run`, `run.jobs.get`, `run.jobs.list`, `run.executions.list` and `run.jobs.delete`.
- **`build`**: `cloudbuild.builds.create`, `cloudbuild.builds.get`, `cloudbuild.builds.list` and `cloudbuild.builds.update`.
- **`container` and `build`** also need `iam.serviceAccounts.actAs` on `infrawrench-ci-runner`, plus `iam.serviceAccounts.get` and `iam.serviceAccounts.create` until it exists.

The Compute Engine, Cloud Run Admin and Cloud Build APIs must be enabled for the kinds you use, the IAM API for `container` and `build`, and the Cloud Resource Manager API for the permission check itself. The check names every API that is switched off at once.

### Lend it to jobs

With **Lend its credentials to jobs** switched on, a job that names the connection in `connections:` gets an access token for its service account, never the key: `gcloud` reads it through `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE`, Terraform through `GOOGLE_OAUTH_ACCESS_TOKEN`, and `CLOUDSDK_CORE_PROJECT` names the project. A token lasts an hour. For longer runs, allow the account longer tokens with the organization policy `constraints/iam.allowServiceAccountCredentialLifetimeExtension` and give it `roles/iam.serviceAccountTokenCreator` on itself; the token then lasts as long as the run may. See [Connections](../features/ci.md#connections).

## Hosting

A Google Cloud connection can be a deploy target for Infrawrench Hosting: each service runs as a Cloud Run service in the project, and Infrawrench's router sends it the service's requests. A build's container image runs unchanged; it must have a `linux/amd64` image, which is what Cloud Run runs.

Each service gets one Cloud Run service, named after the Infrawrench service and labelled as Infrawrench Hosting's. Every release is one revision of it, named after the release, so a deploy that is retried creates nothing new. A new revision gets no traffic and a tag of its own, which gives it its own URL; the router sends a release's requests to that URL, so the release being promoted and the one before it both answer while clients move over. Promoting a release sends all of the service's traffic to its revision and keeps every tag. Old revisions are pruned with their tag and image, but never a revision that takes any traffic. The first release of a service is the exception: Cloud Run always sends a service's traffic somewhere, so it serves from the start.

- **Images** are pushed to an Artifact Registry repository named `iw-hosting` in the service's region, made on first use, under the service's name. Revisions run the image by its digest. A start command is used only when the image has no entrypoint or command of its own.
- **Health checks**: a service with a health check path gets a startup probe on it; a revision that doesn't answer within two minutes never becomes ready, and the deploy fails before it can be promoted.
- **Variables** are set on the container. Cloud Run sets `PORT`, `K_SERVICE`, `K_REVISION` and `K_CONFIGURATION` itself and refuses them, along with names that are empty, contain `=` or start with `X_GOOGLE_`.
- **Limits**: a request body can be at most 32 MiB (the router talks HTTP/1), a request can run for at most 60 minutes, responses stream, and WebSockets work for as long as the request timeout. Memory can be set from 512 MiB to 32 GiB; the vCPUs follow it (1 up to 4 GiB, 2 up to 8 GiB, 4 up to 16 GiB, 6 up to 24 GiB, 8 above).

The services keep Cloud Run's invoker check on, so nothing reaches a revision without a token. Infrawrench creates two service accounts on first use, neither with any role in the project:

- `iw-hosting-run` is the account revisions run as, instead of the project's default compute account (which usually holds Editor). Grant it what your app needs to call other Google Cloud APIs, and nothing more.
- `iw-router-<id>`, one per connection, is the account the router reaches services as. It is given `roles/run.invoker` on each hosted service and nothing else, and the connection's own service account is given "Service Account OpenID Connect Identity Token Creator" on it alone. Each time the router asks, the connection mints a Google ID token for it that lasts one hour and names the service as its audience.

A new account or grant can take a minute or so to reach Google's token service and Cloud Run, so the first requests after a first deploy may wait or answer 403 briefly. Removing the service deletes the Cloud Run service with every revision and its images and, once no hosted service is left in the project, both accounts.

Choosing the target checks the connection's permissions on the project and names any that are missing, along with any API that is switched off (Cloud Run Admin, Artifact Registry, IAM and IAM Service Account Credentials). The connection needs:

- **Cloud Run**: `run.services.create`, `run.services.get`, `run.services.update`, `run.services.delete`, `run.services.list`, `run.services.getIamPolicy`, `run.services.setIamPolicy`, `run.revisions.get`, `run.revisions.list`, `run.revisions.delete`, `run.operations.get` and `run.locations.list`.
- **Artifact Registry**: `artifactregistry.repositories.create`, `artifactregistry.repositories.get`, `artifactregistry.repositories.uploadArtifacts`, `artifactregistry.repositories.deleteArtifacts`, `artifactregistry.versions.delete` and `artifactregistry.packages.delete`.
- **IAM**: `iam.serviceAccounts.get`, `iam.serviceAccounts.create`, `iam.serviceAccounts.delete`, `iam.serviceAccounts.actAs`, `iam.serviceAccounts.getIamPolicy` and `iam.serviceAccounts.setIamPolicy`.

The predefined roles Cloud Run Admin, Artifact Registry Administrator and Service Account Admin plus Service Account User cover all of them.

## Tips and limits

- Service account keys never expire on Google's side, but rotating them is good practice. Paste a new key any time.
- VM pricing is shown when you create a VM. It's an estimate: your actual bill depends on sustained-use discounts and committed-use contracts.
- BigQuery results are paged, and very large queries stream into the grid.

## Set up cost graphs

Google Cloud has no cost API, so [cost graphs and budgets](../features/cloud-costs.md) read your Cloud Billing **BigQuery export**. A billing admin sets this up once, and every step is in the console (there's no API or `gcloud` equivalent).

**1. Create the dataset the export writes to.** In BigQuery, click **Create dataset** in the project you want to bill the queries to. Any name works (`billing_export` is common). You need the dataset before you can turn on the export.

**2. Turn on the export.** Open **Billing > Billing export** ([console.cloud.google.com/billing/export](https://console.cloud.google.com/billing/export)) and choose your Cloud Billing account if asked. Then:

- Open the **BigQuery export** tab.
- Click **Enable standard Export**. Each export type (FOCUS, standard, detailed) is enabled separately. Infrawrench reads the **standard usage cost** one.
- Pick your project from the **Projects** dropdown and your dataset from **Dataset ID**.
- Click **Save**. If the BigQuery API isn't on yet, the page offers **Enable BigQuery API** first.

<insert [Cloud Billing "Billing export" page, BigQuery export tab, with the standard usage cost export enabled and showing the project and dataset it writes to] here>

**3. Copy the table name into Infrawrench.** The export creates a table named `gcp_billing_export_v1_<BILLING_ACCOUNT_ID>`, with the dashes in the billing account ID turned into underscores. It appears a few hours after you save, so come back once it exists. Paste the full `project.dataset.table` into the account's **Billing export table** field:

```
my-project.billing_export.gcp_billing_export_v1_012345_ABCDEF_678901
```

The service account needs `roles/bigquery.jobUser` on its project and `roles/bigquery.dataViewer` on the export dataset. Costs are shown net of credits, broken down by service, region and project. The export only collects data from the day you enable it. It isn't retroactive, so your cost graphs start there instead of covering the usual year of history.

GCP accounts also show the [blended cost basis](../features/cloud-costs.md#blended), which spreads committed-use discount credits across the projects that used the covered SKUs, in proportion to cost. Day totals don't change. Newer spend-based discounts that price usage directly (without a credit) are shown as billed.

Until all three steps are done, GCP cost graphs stay empty and the dashboard shows a banner with a link to the billing export settings for this account's project. See [when collection fails](../features/cloud-costs.md#when-collection-fails).

Expect one more wait after that. A correctly set up export usually has no rows for its first day or two, because Google backfills nothing. During that time the account shows no error, and the dashboard says [there is nothing to collect yet](../features/cloud-costs.md#when-there-is-nothing-to-collect-yet). If it's been longer than that, check the export is still enabled and writing to the dataset you pasted. An export can create its table and then never deliver data if it's turned off again.

### List prices

Infrawrench also reads the export's `cost_at_list` column, the cost at Google's public list price. [Managed accounts](../features/managed-accounts.md#re-rating-to-public-pricing) use it to re-rate a customer's invoice to public pricing. A list price is only shown for a day and service when every row behind it has one (Google fills the column from 29 June 2023). Older export tables without the column still work for cost collection.

## Commitments

GCP accounts fill the [Commitments](../features/commitments.md) section with **committed-use discounts**, read daily from Compute Engine. This needs `compute.commitments.list` (included in `roles/compute.viewer`), and no billing export.

Two things are specific to Google Cloud:

- A committed-use discount is measured in **resource units** (vCPUs, GB of memory, local SSD), and Google reports no price for it. The row shows the committed units and "price not reported".
- Since the commitment is in units, not dollars, its utilization can't be worked out from spend. It reads "not measurable from spend" instead of a percentage, so it never looks like 0%.

## Vulnerability findings

GCP accounts show vulnerability findings from **Artifact Analysis**: the CVEs Google's scanner found in the project's Artifact Registry images (and language packages, when package scanning is on for a repository). For each affected package you see the CVE, the scanner's severity and CVSS score, the installed and fixed versions, whether a fix exists, and whether the CVE is on CISA's Known Exploited Vulnerabilities list. Findings Google has marked _not affected_ or _fixed_ are left out.

What you need:

- The **Container Scanning API** (`containerscanning.googleapis.com`) enabled on the project. Without it nothing is scanned. If the list comes back empty, Infrawrench checks whether this API is on and tells you, instead of reporting a clean project (that check uses `serviceusage.services.get`, which the Viewer role includes).
- The **Container Analysis API** (`containeranalysis.googleapis.com`) enabled.
- `containeranalysis.occurrences.list` on the project, in the **Container Analysis Occurrences Viewer** role (`roles/containeranalysis.occurrences.viewer`). The least-privilege role from the generator above doesn't include it, so add the permission or grant this role as well.

Findings are matched to what's running: **Cloud Run services and jobs** by their container images (every container, sidecars included), and GKE workloads through the Kubernetes plugin. A Cloud Run service deployed by tag matches on repository and tag. One deployed by digest matches exactly.

Limits: Infrawrench reads up to 50,000 occurrences per project. Past that, the source shows an error and keeps the findings it last read. Artifact Analysis only keeps rescanning images pulled in the last 30 days. Older images keep their last results, which can be out of date.

## Quantum readiness

The quantum readiness inventory reads each Cloud KMS key's algorithm (post-quantum ML-KEM, ML-DSA and SLH-DSA keys and the X-Wing hybrid are recognised) and the public key algorithm of each Compute Engine SSL certificate, read from the certificate itself. Cloud Run, Cloud Functions and App Engine URLs are listed as endpoints.

It also reads:

- **SSL policies**: the post-quantum key exchange setting. `DEFAULT` and `ENABLED` mean the load balancer offers the hybrid `X25519MLKEM768` group next to the classical ones (X25519, P-256, P-384), so hybrid is available to clients that ask for it. `DEFERRED` is classical only until October 2027. You can change the setting from the policy's **Edit** form.
- **Certificate Manager certificates**: the public key algorithm of the leaf certificate. A managed certificate that is still provisioning has none yet and shows as unknown.
- **Certificate authorities**: the algorithm of the CA's signing key, read from the CA certificate, so it is right for a CA on a Cloud KMS key of your own too. A CA that has not been activated yet is read from its key spec. CA Service has no post-quantum key type today.

A load balancer with no SSL policy attached is not an SSL policy, so it does not appear here; it behaves like `DEFAULT`.
