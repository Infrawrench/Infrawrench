---
title: AWS
description: Manage EC2, EKS, RDS, Lambda, S3, and most of the AWS surface area.
sidebar_order: 1
---

Connect an AWS account to browse, create and manage the services most teams use every day.

## What you can manage

- **Compute**: EC2 instances, EC2 key pairs, Auto Scaling Groups, Lambda functions, ECS services.
- **Kubernetes**: EKS clusters (links to the [Kubernetes plugin](./kubernetes.md) for pod-level access).
- **Databases**: RDS (Postgres, MySQL, MariaDB, SQL Server, Oracle), Aurora, DocumentDB, Neptune, Redshift, DynamoDB, ElastiCache node-based clusters (Valkey, Redis OSS, Memcached), ElastiCache Serverless caches, OpenSearch Service domains, DB subnet groups.
- **Storage**: S3 buckets, EBS volumes, EFS file systems, Transfer Family servers.
- **Networking**: VPC, Subnets, Security Groups, Internet and NAT Gateways, Elastic IPs, Load Balancers (Application, Network, Gateway and Classic), API Gateway APIs and custom domain names, CloudFront.
- **Messaging**: SQS, SNS.
- **Secrets and identity**: Secrets Manager, IAM users, roles and policies, IAM server certificates, ACM certificates, customer managed KMS keys.
- **CI/CD**: CodeBuild, CodePipeline, Step Functions, Glue, CloudFormation stacks.
- **ML and AI**: SageMaker endpoints, Bedrock foundation models and inference profiles (chat playground and usage metrics).

## Connect your account

1. In the AWS console, go to **IAM > Users > Security credentials > Create access key** for a user with the permissions you need.
2. In Infrawrench, paste the **Access key ID**, **Secret access key** and **Default region**.

![AWS Add-account form with access key / secret / region fields](https://agent-assets.infrawrench.com/docs-screenshots/plugins/aws/add-account.png)

Use least-privilege policies. For read-only browsing, the `ReadOnlyAccess` managed policy is usually enough. To create resources, you need the matching write permissions.

### Check your permissions

The add-account form, and **Check credentials** on the account page, test what your key pair can do for each feature. See [Credential preflight](../core-concepts/credential-preflight.md).

- **Resource inventory**: read-only Describe and List access, such as `ec2:DescribeInstances`, `s3:ListAllMyBuckets`, `rds:DescribeDBInstances`, `lambda:ListFunctions`, `dynamodb:ListTables`.
- **Metrics and dashboards**: `cloudwatch:GetMetricStatistics`, `cloudwatch:GetMetricData`, `cloudwatch:ListMetrics`, plus `logs:FilterLogEvents` and `logs:DescribeLogStreams` for the Logs tabs.
- **Cost reporting**: `ce:GetCostAndUsage`, plus `ce:GetReservationUtilization` for the [blended basis](#blended-commitment-discounts). These are not part of `ReadOnlyAccess`-style policies, so this is the check that most often fails.
- **[Idle resource findings](../features/idle-resources.md)**: `cloudwatch:GetMetricData`, and `pricing:GetProducts` to price what a finding saves.
- **[Cost estimates](../features/cost-estimates.md)**: instance rates need no permission. `pricing:GetProducts` adds volume and storage rates to them, and is the fallback for instance rates. This is also outside typical read-only policies.

The check can generate an IAM policy JSON document for the features you tick. Attach it as an inline policy on the IAM user whose keys you pasted. It also grants `iam:SimulatePrincipalPolicy`, which keeps later checks exact.

## Idle resource findings

Once a day, Infrawrench checks your NAT gateways, load balancers, ElastiCache clusters, provisioned DynamoDB tables and running RDS instances, and flags the ones that did no work over the lookback window (14 days by default). See [Idle resource findings](../features/idle-resources.md) for the rules and where findings appear.

| Type                  | Metrics read                                                                                                    | Fix offered                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| NAT gateway           | `BytesOutToDestination`, `ActiveConnectionCount`, `BytesInFromSource` (per zone for regional NAT gateways)      | Delete it, wait, release its Elastic IP                   |
| Application / Network | `RequestCount` or `NewFlowCount`, `ProcessedBytes`, `ConsumedLCUs`, `HealthyHostCount` across its target groups | Delete it (target groups are left)                        |
| Classic               | `RequestCount`, `HealthyHostCount`                                                                              | Delete it                                                 |
| ElastiCache cluster   | `CurrConnections` per node, `GetTypeCmds` + `SetTypeCmds` (Memcached: `CmdGet` + `CmdSet`)                      | Delete it with a final snapshot, or its replication group |
| DynamoDB table        | `ConsumedRead/WriteCapacityUnits` against `ProvisionedRead/WriteCapacityUnits`                                  | Switch it to on-demand                                    |
| RDS instance          | `DatabaseConnections`                                                                                           | Stop it with a snapshot (Aurora: stop the cluster)        |

The daily check makes CloudWatch metric requests, which AWS bills to your account at its standard rate. Gateway Load Balancers are not checked.

## What you can do

- **SSH terminal** on EC2 instances. See [SSH terminal](../features/ssh-terminal.md).
- **SQL editor** on RDS and Aurora. See [SQL editor](../features/sql-editor.md).
- **File browser** on S3. See [File browsers](../features/file-browsers.md).
- **Document browser** on DynamoDB tables: scan items, and edit, insert or delete documents inline.
- **OpenSearch tab** on OpenSearch Service domains: indices, search and snapshots through the [OpenSearch plugin](./opensearch.md). The endpoint is filled in for you. You still set auth on the OpenSearch tab: basic auth when fine-grained access control is on, or AWS SigV4 (service `es`) with the same IAM credentials.
- **DynamoDB schema and indexes tab**: see the primary key, attribute definitions, and global and local secondary indexes. Add or delete GSIs from the same page. LSIs can only be set when you create the table (a DynamoDB rule). The create form also accepts an optional `secondaryIndexesJson` value so you can declare GSIs and LSIs up front.
- **Send test messages** to SQS queues, SNS topics, Kinesis streams and EventBridge rules from the **Publish** tab. See [Send test messages](../features/send-test-message.md). The IAM user needs `sqs:SendMessage`, `sns:Publish`, `kinesis:PutRecord` and `events:PutEvents` respectively.
- **Secret export to K8s** for RDS, Aurora, Redshift, ElastiCache, S3, Lambda, SQS, SNS, DynamoDB, ECS and EKS. See [Secret export](../features/secret-export-to-kubernetes.md).
- **Bedrock playground** on Bedrock models in your account's home region. You'll see two kinds of entry:
  - **Foundation models** you can call on demand by model ID that produce text.
  - **Inference profiles**: the cross-region profiles Bedrock defines (`us.…`, `eu.…`, `apac.…`, `global.…`) and any application inference profiles you created. Most models released since late 2024 can only be called through a profile, so look here for current Claude, Llama and Nova models. The **Routes to** field names the model behind each profile.

  Open one and chat with it on the **Playground** tab. Replies arrive as one whole message, not streamed. Models that need provisioned throughput aren't listed. **Lifecycle** reads `LEGACY` for models AWS plans to retire. Listing profiles needs `bedrock:ListInferenceProfiles` (without it you still see on-demand models), and chatting needs `bedrock:InvokeModel`.

- **Bedrock usage metrics**: each model or profile has a Metrics tab with invocations, latency, time to first token, input, output and prompt-cache tokens, client and server errors, throttles, and estimated tokens-per-minute quota usage.
- **Edit Lambda functions**: change memory, timeout, ephemeral storage (`/tmp`), runtime, log format and application and system log levels from **Edit** (`lambda:UpdateFunctionConfiguration`). The detail page also shows the architecture, package type, log group (linked in the [dependency graph](../features/dependency-graph.md)), SnapStart setting, whether it is a durable function, and the capacity provider for functions on Lambda Managed Instances. The create form defaults to arm64 (Graviton), which AWS bills at a lower rate, and offers Node.js 24 and 22, Python 3.12 to 3.14 and Ruby 3.3 to 4.0. Node.js 20 isn't offered because AWS deprecated it in April 2026.
- **ElastiCache Serverless caches**: create Valkey, Redis OSS or Memcached serverless caches with optional data-storage and ECPU ceilings and a security group picker. The cache goes in the default VPC's subnets. **Edit** changes the description, both usage ceilings, and snapshot retention and time (`elasticache:ModifyServerlessCache`). Valkey and Redis OSS caches get a **Valkey** or **Redis** tab with a TLS (`rediss://`) connection string. Every cache has a Metrics tab: ECPUs consumed, data stored, hit rate, hits and misses, commands, throttled commands, read and write latency, connections, items, evictions and network bytes. Node-based clusters running Valkey also get the Valkey tab.
- **Logs tabs** on CloudWatch log groups, Lambda functions, App Runner services, CodeBuild projects and EKS clusters show the last 24 hours of CloudWatch Logs (`logs:FilterLogEvents`), newest at the bottom, with follow mode. Use the dropdown to pick what to read:
  - **Log groups**: all streams, or one of the 20 most recently written (`logs:DescribeLogStreams`).
  - **Lambda functions**: the function's log group, including a custom one set in its logging config.
  - **App Runner services**: application output, or App Runner's own service and deployment log.
  - **CodeBuild projects**: the project's configured log group and stream prefix, or `/aws/codebuild/<project>` by default.
  - **EKS clusters**: all control plane components, or one of API server, audit, authenticator, controller manager and scheduler. Control plane logging is off by default. Turn on the log types you need in the EKS console.
- **EKS control plane metrics**: clusters on Kubernetes 1.28 or later have a Metrics tab with the free `AWS/EKS` CloudWatch metrics: API server requests with 4xx, 5xx and 429 responses, p99 latency per verb, in-flight read and mutating requests, API Priority and Fairness seats, pending and unschedulable pods, scheduling attempts by outcome, admission webhook rejections and latency, and etcd database size. The [Kubernetes plugin](./kubernetes.md)'s cost and efficiency series appear on the same tab.
- **Lambda metrics**: invocations, duration, errors, throttles, concurrency and provisioned-concurrency spillover, extension duration, dead-letter and destination delivery failures, async events received, aged and dropped, stream iterator age, Kafka offset lag, and invocations dropped by recursive loop detection. Series a function never emits are hidden.
- **ECS service metrics**: running, desired and pending task counts, deployments, container restarts, network throughput and storage I/O when [Container Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ContainerInsights.html) is on for the cluster. Without it you get CPU and memory utilization only.
- **Capacity runway**: tracks subnet IPv4 addresses in use, Auto Scaling desired capacity against max size, EKS nodes against node group maximums, SQS in-flight messages, Route 53 records per zone, metric filters per log group and WAF web ACL capacity units. For resources pinned to a dashboard it also tracks RDS storage against the allocated size (or the autoscaling maximum), the Aurora and Neptune cluster volume, DocumentDB volume, ElastiCache memory, Serverless cache data and ECPU rate against their limits, OpenSearch and Redshift disk, MSK broker disk, Amazon MQ store and memory, EFS I/O limit, EKS etcd size, and Lambda duration against the timeout.
- **KMS keys**: every customer managed key with its alias, key spec, usage, state, key material origin and rotation status. **Edit** changes the description and turns automatic rotation on or off (`kms:UpdateKeyDescription`, `kms:EnableKeyRotation`, `kms:DisableKeyRotation`); AWS only rotates symmetric encryption keys. **Delete** schedules the key for deletion after the longest waiting period, 30 days (`kms:ScheduleKeyDeletion`), and you can cancel it from the AWS console until then. AWS managed keys (`aws/...`) aren't listed, since you can't change them.
- **Transfer Family servers**: protocols, endpoint type, security policy, host key types and user count, with a Metrics tab for bytes and files in and out. **Edit** moves the server to another security policy (`transfer:UpdateServer`), picked from a list.
- **API Gateway custom domain names**: the domain's endpoint type, certificate, status and TLS security policy. **Edit** changes the security policy (`apigateway:PATCH`). Moving from `TLS_1_0` or `TLS_1_2` to one of the `SecurityPolicy_` policies also sets the endpoint access mode to `BASIC`, which those policies need. Regional and private domains take the `SecurityPolicy_TLS13_` names and edge-optimized domains the `_EDGE` names. Custom domains aren't deleted from Infrawrench.
- **EC2 key pairs and IAM server certificates**: listed with their key type or key algorithm, and deletable (`ec2:DeleteKeyPair`, `iam:DeleteServerCertificate`). Infrawrench never downloads a private key, and it reads a server certificate only to work out its key algorithm.
- **Read-only manifest view** for most resources.

![DynamoDB detail page showing the Schema & indexes tab with a primary key section, an attribute definitions table, and the global secondary index pills with their build status](https://agent-assets.infrawrench.com/docs-screenshots/plugins/aws/dynamodb-schema-indexes.png)

![DynamoDB Create resource form with the optional "Secondary indexes (optional)" textarea expanded showing an example JSON value](https://agent-assets.infrawrench.com/docs-screenshots/plugins/aws/dynamodb-create-secondary-indexes.png)

## Just-in-time access

[Just-in-time access](../features/just-in-time-access.md) on AWS uses **IAM Identity Center**. A grant gives an Identity Center user a permission set on an AWS account, and ending the grant removes it. Connect your organization's management account, or the delegated administrator for IAM Identity Center. Infrawrench finds your Identity Center instance in whichever region it's enabled, and shows your accounts and permission sets as pickers.

The credentials need `sso:ListInstances`, `sso:ListPermissionSets`, `sso:DescribePermissionSet`, `sso:ListAccountAssignments`, `sso:CreateAccountAssignment`, `sso:DeleteAccountAssignment`, `sso:DescribeAccountAssignmentCreationStatus`, `sso:DescribeAccountAssignmentDeletionStatus`, `identitystore:GetUserId`, `identitystore:DescribeUser`, `identitystore:ListUsers` and `organizations:ListAccounts`. Without `organizations:ListAccounts`, only the connected account is offered. Creating assignments also needs the IAM permissions Identity Center uses to set up the permission set in the target account. The AWS managed `AWSSSOMemberAccountAdministrator` policy covers them.

Requesters are matched to Identity Center users by email address, then by user name. AWS doesn't expire assignments on its own, so Infrawrench removes them when the window ends. If the user already has that permission set on that account, nothing is created or removed.

## Pick a size and region

The create forms offer current-generation sizes: Graviton RDS classes (`db.t4g`, `db.m7g`/`db.r7g`, and Graviton4 `db.m8g`/`db.r8g`), `cache.t4g`, `cache.m7g` and `cache.r7g` ElastiCache nodes, Graviton3 and Graviton4 OpenSearch instances, and RA3 and Graviton RG nodes for Redshift. DC2 Redshift nodes aren't offered because AWS no longer accepts new DC2 clusters. Graviton4 and RG sizes aren't in every region yet. If AWS rejects one, pick the previous generation.

The region pickers include every commercial region, including the opt-in regions added since 2023: Calgary (`ca-west-1`), Mexico (`mx-central-1`), Melbourne, Malaysia, New Zealand and Thailand (`ap-southeast-4` to `ap-southeast-7`) and Taipei (`ap-east-2`). Enable an opt-in region on your account before you create anything there.

## Run CI jobs

An AWS connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job gets fresh compute in the connection's region (or the job's `cloud.region`), which is removed when the job ends:

| `cloud.kind` | Runs on                        | Default `machine`       | Default `image`                                           |
| ------------ | ------------------------------ | ----------------------- | --------------------------------------------------------- |
| `vm`         | An EC2 instance                | `t3.large`              | Ubuntu 24.04                                              |
| `container`  | A one-off ECS task on Fargate  | `2vcpu-4gb`             | `public.ecr.aws/docker/library/buildpack-deps:noble-curl` |
| `build`      | A CodeBuild build, with Docker | `BUILD_GENERAL1_MEDIUM` | `aws/codebuild/standard:8.0`                              |

A Fargate `machine` is `<vCPUs>vcpu-<GiB>gb` and must be one of Fargate's CPU and memory pairs. A CodeBuild `machine` is a compute type, such as `BUILD_GENERAL1_LARGE`.

The job's compute holds no useful AWS credentials. An EC2 instance gets no instance profile, and a Fargate task gets no task or execution role. CodeBuild always gives a build its project's service role, so Infrawrench creates a role named `infrawrench-ci-codebuild` with no permissions, and builds run as that role. Don't attach policies to it. Every job also stops on its own when its time is up: an instance shuts itself down, a task's command ends itself, and a build has CodeBuild's own timeout.

Container and build jobs start in the default VPC and in a cluster and a project named `infrawrench-ci`, which Infrawrench creates on first use. Opting a connection in checks its permissions and names any that are missing:

- **`vm`**: `ec2:RunInstances`, `ec2:CreateTags`, `ec2:DescribeInstances`, `ec2:TerminateInstances` and `ssm:GetParameters`.
- **`container`**: `ecs:CreateCluster`, `ecs:DescribeClusters`, `ecs:RegisterTaskDefinition`, `ecs:DescribeTaskDefinition`, `ecs:ListTaskDefinitions`, `ecs:DeregisterTaskDefinition`, `ecs:DeleteTaskDefinitions`, `ecs:RunTask`, `ecs:TagResource`, `ecs:DescribeTasks`, `ecs:ListTasks`, `ecs:StopTask` and `ec2:DescribeSubnets`.
- **`build`**: `codebuild:BatchGetProjects`, `codebuild:CreateProject`, `codebuild:StartBuild`, `codebuild:BatchGetBuilds`, `codebuild:ListBuildsForProject`, `codebuild:StopBuild`, `iam:GetRole`, `iam:CreateRole` (until the role exists) and `iam:PassRole` on `infrawrench-ci-codebuild`.

ECS and CodeBuild writes have no dry run, so the check for `container` and `build` uses the IAM policy simulator, which needs `iam:SimulatePrincipalPolicy`. The first ECS cluster in an account also needs `iam:CreateServiceLinkedRole`, once, if the ECS service-linked role doesn't exist yet.

### Lend it to jobs

With **Lend its credentials to jobs** switched on, a job that names the connection in `connections:` gets STS session credentials minted from its access key for that run, never the key: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_REGION` and a profile named after the connection in `~/.aws`. They expire after four hours. `sts:GetSessionToken` needs no permission, and the session can do what the IAM user can, except call IAM, or STS beyond `AssumeRole` and `GetCallerIdentity`. See [Connections](../features/ci.md#connections).

## Hosting

An AWS connection can be a deploy target for Infrawrench Hosting: each service runs as a Lambda function in the account, and Infrawrench's router sends it the service's requests. A build's zip or container image runs unchanged, because Infrawrench adds AWS's [Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter), which turns Lambda's events into ordinary HTTP requests to the port the app listens on.

Each service gets one function, named after the service and tagged as Infrawrench Hosting's. Every release publishes one numbered version of it, and a version's description names its release, so a deploy that is retried publishes nothing new. Promoting a release points the function's `live` alias at its version. Old versions are pruned, but never the one `live` points at. Removing the service deletes the function, its image repository and, once no hosted function is left in the account, the two IAM roles described below.

- **Zip builds** run on the managed runtime their start command needs (Node.js, Python, Java, .NET, Ruby, or `provided.al2023` for anything else), on x86_64. A zip can be at most 50 MB.
- **Container images** are pushed to an ECR repository named after the service, with the adapter added as one more layer, and run on the image's own architecture (x86_64 or arm64).
- **SnapStart** is turned on for Python, Java and .NET zip builds, which cuts their cold starts, except in the regions that don't offer it yet (New Zealand and Taipei).
- **Limits**: a request body can be at most 4 MiB (Lambda's 6 MB invocation payload, with room for the request around it), a request can run for at most 30 minutes, responses are buffered rather than streamed, and there are no WebSockets. Memory can be set from 128 MB to 10,240 MB; at 1,769 MB a function has one full vCPU.

Infrawrench creates two roles on first use. `iw-hosting-lambda-exec` is the functions' execution role, with only `AWSLambdaBasicExecutionRole` (writing logs). `iw-hosting-router-<id>` is the role the router assumes; it trusts only the connection's own principal (its IAM user, or the role it assumes) and may only invoke functions whose names start with `iw-`. Each time the router asks, it gets credentials for one hour, narrowed further to the one function it is calling. Because the router assumes a role, the connection must use an IAM user or an assumed role, not the account's root user.

Choosing the target checks the connection's permissions and names any that are missing. Lambda and IAM writes have no dry run, so the check uses the IAM policy simulator, which needs `iam:SimulatePrincipalPolicy`. The connection needs:

- **Lambda**: `lambda:CreateFunction`, `lambda:GetFunction`, `lambda:GetFunctionConfiguration`, `lambda:UpdateFunctionCode`, `lambda:UpdateFunctionConfiguration`, `lambda:PublishVersion`, `lambda:ListVersionsByFunction`, `lambda:InvokeFunction`, `lambda:GetAlias`, `lambda:CreateAlias`, `lambda:UpdateAlias`, `lambda:DeleteFunction`, `lambda:ListFunctions`, `lambda:ListTags`, `lambda:TagResource` and `lambda:GetLayerVersion`.
- **IAM and STS**: `iam:GetRole`, `iam:CreateRole`, `iam:TagRole`, `iam:AttachRolePolicy`, `iam:PutRolePolicy`, `iam:PassRole`, `iam:ListRolePolicies`, `iam:ListAttachedRolePolicies`, `iam:DeleteRolePolicy`, `iam:DetachRolePolicy`, `iam:DeleteRole` and `sts:AssumeRole`, on roles named `iw-hosting-*`.
- **ECR** (container images only): `ecr:CreateRepository`, `ecr:DescribeRepositories`, `ecr:ListTagsForResource`, `ecr:TagResource`, `ecr:BatchCheckLayerAvailability`, `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload`, `ecr:PutImage`, `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:SetRepositoryPolicy`, `ecr:GetRepositoryPolicy`, `ecr:BatchDeleteImage` and `ecr:DeleteRepository`.
- **Regions**: `ec2:DescribeRegions`, to offer only the regions the account has enabled.

The Lambda and ECR permissions can be limited to resources named `iw-*`.

## Tips and limits

- Each AWS account in Infrawrench uses one region for defaults. Add more accounts if you work across regions.
- STS assume-role isn't supported yet. Use a dedicated IAM user for now.
- Rate limits (especially on EC2 describe APIs) can slow very large accounts. The sidebar refreshes every 30 seconds, which is usually fine.

## Cost graphs

AWS accounts feed [cost graphs and budgets](../features/cloud-costs.md) from Cost Explorer. Costs are collected daily and broken down by service, region and [charge type](../features/cloud-costs.md#charge-types-and-cash-vs-amortized), on both a cash and an [amortized](../features/cloud-costs.md#cash-amortized-and-blended) basis.

- The IAM user needs `ce:GetCostAndUsage`. It isn't part of typical read-only policies, so add a small policy for it. Charge types and amortized cost need no extra permission.
- AWS charges **$0.01 per Cost Explorer request**. A normal day costs 3 to 6 requests, and the one-time 365-day backfill about 39. That's well under a dollar a month per account.
- Per-resource cost breakdown isn't collected (Cost Explorer keeps it for only 14 days).

### Charge types

Each cost row has a charge type. Here's how AWS record types map to what you see:

| Cost Explorer record type                                                            | Infrawrench charge type  |
| ------------------------------------------------------------------------------------ | ------------------------ |
| `Usage`                                                                              | Usage                    |
| `DiscountedUsage` (reservation-applied usage)                                        | Commitment-covered usage |
| `SavingsPlanCoveredUsage`                                                            | Commitment-covered usage |
| `RIFee`, `Fee`, `SavingsPlanUpfrontFee`, `SavingsPlanRecurringFee`                   | Commitment fee           |
| `SavingsPlanNegation`                                                                | Commitment discount      |
| `Credit`                                                                             | Credit                   |
| `Refund`                                                                             | Refund                   |
| `Tax`                                                                                | Tax                      |
| `Support`                                                                            | Support                  |
| `Discount` (EDP, private rate, solution provider), `BundledDiscount`, anything newer | Other                    |

A few things to know:

- **Rows that aren't usage have no region.** Taxes, credits, support fees and reservation fees appear under their service with the region blank. Cost Explorer reports most of them without a region anyway.
- **Usage covered by a Reserved Instance or Savings Plan is still usage**, shown as its own charge type. That's what the [Commitments](../features/commitments.md) coverage figure uses. `SavingsPlanNegation` is the actual Savings Plan discount. Reserved Instances have no equivalent line.
- **`Fee` counts as a commitment fee.** AWS mostly uses it for the upfront fee on an All Upfront or Partial Upfront RI, though it occasionally covers other subscriptions.
- **AWS discount programs show as "Other".** An Enterprise Discount Program or private-rate discount isn't a credit, and Infrawrench has no charge type for negotiated discounts.

![Cost graph for an AWS account grouped by Charge type, showing a usage band with smaller commitment fee, tax and credit bands stacked on it](https://agent-assets.infrawrench.com/docs-screenshots/plugins/aws/cost-graph.png)

### List prices for re-rating invoices

On-demand usage is billed at AWS's public rate, with negotiated discounts on their own lines, so it's used as the list price when a [managed account](../features/managed-accounts.md#re-rating-to-public-pricing) is re-rated to public pricing. Spot usage is re-rated at the Spot price it ran at. Usage covered by a reservation or Savings Plan has no on-demand figure, so it uses the customer's uplift instead. No extra permission is needed.

### Blended commitment discounts

AWS accounts also report the [blended cost basis](../features/cloud-costs.md#blended). For reservation-covered hours, this needs the **`ce:GetReservationUtilization`** permission on top of `ce:GetCostAndUsage`. Without it, collection still works, and only reservation-covered services show as amortized on the blended basis. The extra Cost Explorer requests are only made on days with covered usage.

### Amortized cost

Amortized cost comes at no extra cost. It matters most for reservations: on a cash basis, AWS prices RI-covered usage at zero, so a reserved fleet looks free and the reservation looks like pure expense. Amortized cost shows what those hours are actually worth.

That's also why commitment coverage, utilization and the savings planner use amortized figures only. On cash figures, covered hours cost nothing, so coverage would read 0% for any account that has bought a commitment.

### Costs aren't linked to individual commitments

Cost rows aren't linked to the specific reservation or Savings Plan they belong to, because AWS's cost API can't group by it. The [Commitments](../features/commitments.md) section lists what you own and what it cost, and cost graphs show commitment fees, discounts and covered usage as their own charge types. But you can't see which Savings Plan paid for a given hour.

### Days collected by older versions

Nothing is required of you. Older days are corrected automatically as they're re-collected. The [restatement window](../features/cloud-costs.md) refreshes the last few days on its own. To refresh your whole history, clear the account's backfill marker so the next cost pass re-collects all 365 days (about 39 requests, about $0.39).

Earlier docs described a manual `ALTER TABLE cost_daily DELETE`. Don't run it. It's no longer needed.

## Commitments

AWS accounts feed the [Commitments](../features/commitments.md) section with **EC2 Reserved Instances**, **RDS Reserved Instances** (per region) and **Savings Plans**, refreshed daily. Expired and queued ones are included.

- Add `ec2:DescribeReservedInstances`, `rds:DescribeReservedDBInstances` and `savingsplans:DescribeSavingsPlans` alongside `ce:GetCostAndUsage`.
- A Compute Savings Plan shows "All regions". That's accurate: it follows your compute wherever it runs.
- Savings Plans' recurring payment isn't shown, because AWS doesn't say what period the figure covers.
- Cost rows aren't linked to an individual reservation or plan. See [above](#costs-arent-linked-to-individual-commitments).

## Network costs

AWS can feed [network costs](../features/network-costs.md), which show priced traffic from source to destination using **VPC Flow Logs**.

- Needs `ec2:DescribeFlowLogs`, `ec2:DescribeNetworkInterfaces`, `logs:StartQuery` and `logs:GetQueryResults`.
- **It's off until an org admin turns it on.** CloudWatch Logs Insights bills each scan to your account per GB, and busy VPC flow logs are large.
- Only flow logs delivered to **CloudWatch Logs** can be read. S3 or Firehose destinations are listed but can't be queried.
- Use a **custom** record format with at least `srcaddr`, `dstaddr`, `bytes` and `flow-direction`. The default format (version 2) doesn't include `flow-direction`. Also add `az-id`, `instance-id`, `traffic-path`, `interface-type` and `pkt-dst-aws-service` so addresses can be matched to resources.
- Flows are read for the credential's **own region only**, since each region is a separate log group and a separate charge.

Cross-AZ transfer is priced at $0.01/GB **in each direction**, matching how AWS bills both ends.

## Vulnerability findings

AWS accounts show the open CVEs **Amazon Inspector** has found in every enabled region.

- Needs `inspector2:ListFindings`, and Inspector activated (with ECR, Lambda standard or EC2 scanning) in the regions you use. AWS bills Inspector per scanned resource. Reading findings costs nothing extra.
- Only **active package vulnerability** findings are shown. Suppressed and closed findings, network reachability findings and Lambda code scanning findings are left out.
- **ECR images** are shown by pull reference (`<account>.dkr.ecr.<region>.amazonaws.com/<repository>`) and digest, so a finding links to every running workload that pulls that image, on any connected provider (Kubernetes pods, Cloud Run, Container Apps).
- **Lambda functions** and **EC2 instances** link directly to their Lambda and EC2 resources.
- Regions that refuse the read (Inspector not activated, or a service control policy denies it) are skipped. If every region refuses, you'll see a permission or setup prompt instead of an empty list.
- Up to 50,000 findings are read per region and stored per account. Past that, the source shows an error and keeps the findings it last read.

## AI spend by caller

Bedrock lines on the bill carry the `ai:provider` tag (and `ai:model` for Marketplace editions such as "Claude 3.5 Sonnet (Amazon Bedrock Edition)"). Three [AI attribution](../features/ai-attribution.md) sources read per-request logs through this account:

- **Bedrock invocation logs (S3)**: the log objects under `AWSLogs/<account>/BedrockModelInvocationLogs/<region>/YYYY/MM/DD/`. Needs `s3:ListBucket` and `s3:GetObject` on the bucket.
- **Bedrock invocation logs (CloudWatch Logs)**: one Logs Insights query per day, billed to your account per GB scanned. Needs `logs:StartQuery`, `logs:GetQueryResults` and `logs:StopQuery`.
- **Custom request logs (JSONL in S3)**: the documented JSONL format under a prefix you choose.

All three need `bedrock:GetModelInvocationLoggingConfiguration` to preselect the bucket or log group Bedrock writes to. Tag requests with the Converse `requestMetadata` field or the `X-Amzn-Bedrock-Request-Metadata` header. Logs are read for the credential's own region.

## Dependency graph

The [dependency graph](../features/dependency-graph.md) draws your VPC wiring exactly. EC2 instances link to their VPC, subnet and security groups. Subnets, security groups, load balancers, target groups, NAT gateways and internet gateways link to their VPC. These links appear as soon as the account syncs, with nothing to set up.

**DB subnet groups** are listed as their own resource. Aurora, DocumentDB and Neptune clusters link to their DB subnet group, which links to its VPC and each subnet it spans. Open the group to see every database that shares it.

![Dependency graph showing an Aurora cluster linked to a DB subnet group, which fans out to a VPC and two subnets](https://agent-assets.infrawrench.com/docs-screenshots/plugins/aws/dependency-graph-aurora-subnet-group.png)

## Quantum readiness

The quantum readiness inventory reads:

- **Certificates**: the key algorithm of each ACM certificate and each IAM server certificate.
- **KMS keys**: the key spec of each customer managed key. `ML_DSA_` and `ML_KEM_` keys are post-quantum, RSA and elliptic-curve keys are not, and symmetric and HMAC keys aren't affected.
- **Load balancers**: the TLS security policies of each HTTPS and TLS listener, with the key exchange groups each policy offers, so a `-PQ-` policy shows its hybrid groups.
- **CloudFront**: each distribution's viewer security policy. CloudFront offers hybrid post-quantum key exchange on TLS 1.3 under every policy, so there is no setting to turn on; the policy only decides which older protocols viewers may still use.
- **API Gateway custom domain names**: the security policy. The policies with `PQ` in the name offer hybrid key exchange; `TLS_1_0`, `TLS_1_2` and the other policies are read as classical only.
- **Transfer Family servers**: the security policy as its SSH key exchange list for SFTP (the 2025 policies put three hybrid ML-KEM exchanges first; older ones, including the default `TransferSecurityPolicy-2024-01`, have none) and as its TLS suites for FTPS, plus the server's host key types. Host keys are RSA, ECDSA or Ed25519; AWS has no post-quantum host key type.
- **EC2 key pairs**: the key type, `rsa` or `ed25519`. AWS doesn't report the size of an RSA key pair.

Load balancer, CloudFront, API Gateway, App Runner and EKS hostnames and API Gateway custom domain names are listed as endpoints, and EC2 public DNS names and public SFTP servers as SSH endpoints.

Some of this costs extra reads: one `DescribeListeners` call per load balancer, one `DescribeKey` per customer managed KMS key (plus `GetKeyRotationStatus` for symmetric keys), one `GetServerCertificate` per IAM server certificate, and one `DescribeServer` and one `ListHostKeys` per Transfer Family server. The policy template under **Check your permissions** includes them: `kms:ListKeys`, `kms:ListAliases`, `kms:DescribeKey`, `kms:GetKeyRotationStatus`, `iam:ListServerCertificates`, `iam:GetServerCertificate`, `transfer:ListServers`, `transfer:DescribeServer` and `transfer:ListHostKeys`. If you connected before these were added, copy the template again. A key whose key policy doesn't let your IAM user describe it is left out.
