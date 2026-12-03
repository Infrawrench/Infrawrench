import type { Credentials } from "./plugin.js";
import { attempt, attemptStream, runPluginEffect } from "@infrawrench/plugin-base/effect";
import type { PluginEffect } from "@infrawrench/plugin-base";
import type {
  ExtendedSupportCharge,
  PluginClient,
  ResourceInstance,
  DetailViewSchema,
  SidebarItemSchema,
  ResourceTypeDefinition,
  StorageObject,
  ArtifactEntry,
  CreateResourceConfig,
  DashboardStat,
  MetricSeries,
  CommitmentRecord,
  CostEstimate,
  CostFetchRange,
  CostFetchResult,
  CredentialExport,
  HostServices,
  LogsFetchParams,
  LogsFetchResult,
  NetworkFlowFetchRange,
  NetworkFlowFetchResult,
  PreflightResult,
  ChatMessage,
  ChatStreamEvent,
  PublishMessagePayload,
  PublishMessageResult,
  QuotaUsage,
  IdleFindingRecord,
  IdleScanRequest,
  VulnerabilityFinding,
  PriceCatalogRequest,
  PriceCatalogResult,
  BusinessMetricSourceOption,
  BusinessMetricSourceRange,
  BusinessMetricSourceResult,
  JitAccessPresence,
  JitGrantResult,
  JitGrantSpec,
  JitIdentity,
  JitPrincipal,
  JitRole,
  JitScope,
} from "@infrawrench/plugin-base";
import {
  fetchInstanceOnDemandRates,
  type InstancePricingHostServices,
} from "@infrawrench/plugin-base";
import { withAiCostTags, withMetricsCapability } from "@infrawrench/plugin-base";
import type {
  AiRequestLogFetchRange,
  AiRequestLogFetchResult,
  AiRequestLogLocation,
} from "@infrawrench/plugin-base";
import {
  classifyAwsCostRow,
  fetchAwsAiRequestLogs,
  listAwsAiRequestLogLocations,
} from "./ai-request-logs.js";
import type { AwsCredentials } from "./auth.js";
import type {
  CiComputeStatus,
  CiCredentialRequest,
  CiExecutorKind,
  CiHandle,
  CiLentMaterial,
  CiPreflightResult,
  CiStartSpec,
  CiTaggedCompute,
} from "@infrawrench/plugin-base";
import { lendAwsSession, sessionFromResponse, stsHost } from "./ci-credential.js";
import type {
  DeployInvokeDetails,
  DeployPreflightResult,
  DeployRouterCredentials,
  DeploySpec,
  DeployTaggedVersion,
  DeployedVersion,
} from "@infrawrench/plugin-base";
import {
  type AwsDeployCalls,
  lambdaDeployVersion,
  lambdaInvokeDetails,
  lambdaListTagged,
  lambdaPreflight,
  lambdaPromote,
  lambdaPrune,
  lambdaRouterCredentials,
  lambdaTeardown,
  liveDeployCalls,
} from "./deploy-lambda.js";
import {
  awsCiListTagged,
  ciPreflight,
  ciStart,
  ciStatus,
  ciTeardown,
  type Ec2Call,
} from "./ci-executor.js";
import type { AwsCiCalls } from "./ci-calls.js";
import {
  codebuildPreflight,
  codebuildStart,
  codebuildStatus,
  codebuildTeardown,
} from "./ci-codebuild.js";
import { ecsPreflight, ecsStart, ecsStatus, ecsTeardown } from "./ci-ecs.js";
import type { ListerContext } from "./resource-listers.js";
import {
  listEC2Instances,
  listEBSVolumes,
  listVPCs,
  listEKSClusters,
  listRDSInstances,
  listS3Buckets,
  listLambdaFunctions,
  listECSServices,
  listDynamoDBTables,
  listElastiCacheClusters,
  listSQSQueues,
  listSNSTopics,
  listECRRepositories,
  listSecretsManagerSecrets,
  listCloudFrontDistributions,
  listIAMUsers,
} from "./resource-listers.js";
import {
  listRoute53HostedZones,
  listRoute53RecordSets,
  listALBs,
  listClassicELBs,
  listTargetGroups,
  listAutoScalingGroups,
  listIAMRoles,
  listSecurityGroups,
  listSubnets,
  listRouteTables,
  listNATGateways,
  listElasticIPs,
  listStepFunctions,
  listEventBridgeRules,
  listKinesisStreams,
  listRedshiftClusters,
  listRDSClusters,
  listOpenSearchDomains,
  listACMCertificates,
  listWAFWebACLs,
  listCodeBuildProjects,
  listCodePipelines,
  listCloudFormationStacks,
  listSSMParameters,
  listEFSFileSystems,
  listAPIGateways,
  listCloudWatchAlarms,
  listCloudWatchLogGroups,
  listAppRunnerServices,
  listGlueDatabases,
  listInternetGateways,
  listCloudTrailTrails,
  listMSKClusters,
  listNeptuneClusters,
  listDocumentDBClusters,
  listDBSubnetGroups,
  listMQBrokers,
  listBatchJobQueues,
  listSageMakerEndpoints,
  listBedrockModels,
  listElastiCacheServerlessCaches,
  listRoute53HealthChecks,
  listCognitoUserPools,
  listBackupVaults,
  listKMSKeys,
  listEC2KeyPairs,
  listIAMServerCertificates,
  listTransferServers,
  listAPIGatewayDomains,
} from "./resource-listers-extended.js";
import type { AwsCreateContext } from "./create-handlers.js";
import { awsGetCreateConfig, awsCreateResource } from "./create-handlers.js";
import {
  ec2Call,
  ec2QueryCall,
  hostForService,
  jsonCall,
  jsonGetCall,
  queryPostCall,
  restJsonCall,
  xmlGetCall,
} from "./client-transport.js";
import { listAllIAMPolicies, policiesToOptions } from "./iam-policies.js";
import {
  deleteStorageObject,
  getBucketPolicy,
  listStorageObjects,
  makeStorageFolder,
  putBucketPolicy,
  uploadStorageObject,
} from "./s3-storage.js";
import {
  renderDetail as renderDetailImpl,
  renderSidebarItem as renderSidebarItemImpl,
} from "./render-resource.js";
import {
  fetchDashboardStats as fetchDashboardStatsImpl,
  fetchMetricSeries as fetchMetricSeriesImpl,
} from "./dashboard-metrics.js";
import { estimateAwsCost } from "./cost-estimate.js";
import { awsInstancePricing } from "./instance-pricing.js";
import { SIZE_PICKER_PRICING } from "./instance-sizes.js";
import {
  buildServerlessCacheModifyParams,
  modifyServerlessCache,
  updateApiGatewayDomain,
  updateKmsKey,
  updateTransferServer,
  updateLambdaFunction,
} from "./update-handlers.js";
import {
  fetchEc2MonthlyPrices,
  getProducts,
  HOURS_PER_MONTH as PRICING_HOURS_PER_MONTH,
} from "./pricing.js";
import { fetchAwsCostData } from "./cost-data.js";
import { fetchAwsPriceCatalog } from "./price-catalog.js";
import { fetchAwsCommitments } from "./commitments.js";
import { fetchAwsExtendedSupportCharges } from "./extended-support.js";
import {
  fetchAwsQuotas,
  type AwsGetDefaultServiceQuotaResponse,
  type AwsListServiceQuotasResponse,
} from "./quotas.js";
import { fetchAwsIdleFindings } from "./idle-findings.js";
import {
  fetchAwsVulnerabilityFindings,
  type InspectorListFindingsResponse,
} from "./vulnerabilities.js";
import { AWS_NETWORK_FLOW_CAPABILITY, fetchAwsNetworkFlows } from "./network-flows.js";
import { listCloudWatchSourceOptions, runCloudWatchSource } from "./business-metric-source.js";
import { callGetMetricStatistics } from "./metrics/cw-helpers.js";
import { ensureArray, parseXml } from "./xml.js";
import { attachResource as attachResourceImpl } from "./attach-handlers.js";
import { resolveOutput as resolveOutputImpl } from "./resolve-output.js";
import { deleteResource as deleteResourceImpl } from "./delete-handlers.js";
import { executeFieldAction as executeFieldActionImpl } from "./field-actions.js";
import { executeDynamoDbCommand } from "./dynamodb-handlers.js";
import { publishSqs, publishSns, publishKinesis, publishEventBridge } from "./publish-handlers.js";
import { fetchSigned } from "./signed-request.js";
import { getCallerIdentity, runAwsPreflight, simulateCallerActions } from "./preflight.js";
import {
  checkAwsJitAccess,
  grantAwsJitAccess,
  listAwsJitPrincipals,
  listAwsJitRoles,
  listAwsJitScopes,
  resolveAwsJitPrincipal,
  revokeAwsJitAccess,
  type AwsJitContext,
} from "./jit-access.js";
import { AWS_LOG_TYPES, getAwsLogs } from "./logs.js";
import { classifyAwsFailure, isRegionUnavailable, reportTypeUnread } from "./aws-errors.js";

export class AWSClient implements PluginClient {
  private readonly creds: AwsCredentials;
  private readonly resourceTypes: ResourceTypeDefinition[];

  constructor(
    credentials: Credentials,
    resourceTypes: ResourceTypeDefinition[] = [],
    services?: HostServices,
  ) {
    this.resourceTypes = resourceTypes;
    const accessKeyId = credentials["accessKeyId"];
    const secretAccessKey = credentials["secretAccessKey"];
    const region = credentials["region"] ?? "us-east-1";
    if (!accessKeyId || !secretAccessKey) {
      throw new Error("AWS plugin: missing accessKeyId or secretAccessKey");
    }
    this.creds = {
      accessKeyId,
      secretAccessKey,
      region,
      ...(services?.http ? { http: services.http } : {}),
    };
    this.instancePricing = services?.instancePricing;
  }

  private makeId(accountId: string, typeId: string, externalId: string): string {
    return `${accountId}:${typeId}:${externalId}`;
  }

  /**
   * Resource types that live outside any single region (S3 ListBuckets, IAM,
   * Route 53, CloudFront, ACM-on-CloudFront, …). Listing these once is enough:
   * fanning out across regions would just yield duplicates. Per-bucket S3
   * detail calls still pin to the bucket's home region, but discovery is
   * global.
   */
  private static readonly GLOBAL_TYPES = new Set([
    "s3-bucket",
    "iam-user",
    "iam-role",
    "iam-server-certificate",
    "route53-hosted-zone",
    "route53-record-set",
    "cloudfront-distribution",
  ]);

  /**
   * Regional types listed from the credential's home region only. Bedrock
   * models are a per-region catalog with the same ids everywhere, so a
   * fan-out would yield one duplicate per region, and the Converse playground
   * signs against the home region anyway.
   */
  private static readonly HOME_REGION_TYPES = new Set(["bedrock-model"]);

  /**
   * Maximum number of regions queried in parallel during a fan-out list. AWS
   * accounts have a single shared API rate limit, and the plugin's own rate
   * limiter (capacity 120, refill 8/s in manifest) is the real ceiling, so
   * picking a moderate concurrency keeps a typed-out user-action snappy
   * without burning the bucket on a single refresh.
   */
  private static readonly REGION_FANOUT_CONCURRENCY = 8;

  private enabledRegionsCache: string[] | null = null;
  private enabledRegionsPromise: Promise<string[]> | null = null;

  private credsFor(region: string): AwsCredentials {
    return { ...this.creds, region };
  }

  private ctxFor(region: string): ListerContext {
    const creds = this.credsFor(region);
    return {
      ec2: <T>(action: string, params?: Record<string, string>) =>
        ec2Call<T>(creds, action, params),
      json: <T>(service: string, target: string, body: Record<string, unknown>) =>
        jsonCall<T>(creds, service, target, body),
      jsonGet: <T>(service: string, path: string) => jsonGetCall<T>(creds, service, path),
      restJson: <T>(
        service: string,
        path: string,
        body?: Record<string, unknown>,
        method?: "POST" | "GET",
      ) => restJsonCall<T>(creds, service, path, body, method),
      ec2Query: <T>(
        service: string,
        action: string,
        version: string,
        params?: Record<string, string>,
      ) => ec2QueryCall<T>(creds, service, action, version, params),
      xmlGet: <T>(service: string, path?: string) => xmlGetCall<T>(creds, service, path),
      id: (accountId, typeId, externalId) => this.makeId(accountId, typeId, externalId),
      now: () => new Date().toISOString(),
      region,
      creds,
    };
  }

  private readonly instancePricing: InstancePricingHostServices | undefined;

  private createCtxFor(region: string): AwsCreateContext {
    const creds = this.credsFor(region);
    const sub: AwsCreateContext = {
      creds,
      hostForService: (s) => hostForService(creds, s),
      ec2: <T>(action: string, params?: Record<string, string>) =>
        ec2Call<T>(creds, action, params),
      json: <T>(service: string, target: string, body: Record<string, unknown>) =>
        jsonCall<T>(creds, service, target, body),
      ec2Query: <T>(
        service: string,
        action: string,
        version: string,
        params?: Record<string, string>,
      ) => ec2QueryCall<T>(creds, service, action, version, params),
      queryPost: <T>(
        service: string,
        action: string,
        version: string,
        params?: Record<string, string>,
      ) => queryPostCall<T>(creds, service, action, version, params),
      xmlGet: <T>(service: string, path?: string) => xmlGetCall<T>(creds, service, path),
      makeId: (accountId, typeId, externalId) => this.makeId(accountId, typeId, externalId),
      listAllIAMPolicies: (scope) => listAllIAMPolicies(creds, scope),
      policiesToOptions: (raw, category) => policiesToOptions(raw, category),
      getResource: (typeId, resourceId, accountId) =>
        runPluginEffect(this.getResource(typeId, resourceId, accountId)),
      withRegion: (r: string) => this.createCtxFor(r),
      instancePricing: this.instancePricing,
    };
    return sub;
  }

  private get createCtx(): AwsCreateContext {
    return this.createCtxFor(this.creds.region);
  }

  /**
   * Return the regions enabled on this AWS account. Calls `DescribeRegions`
   * once and caches the result for the lifetime of this client instance. The
   * call is signed from the user's home region so it works even if some
   * regions are disabled.
   */
  private async getEnabledRegions(): Promise<string[]> {
    if (this.enabledRegionsCache) return this.enabledRegionsCache;
    if (this.enabledRegionsPromise) return this.enabledRegionsPromise;
    this.enabledRegionsPromise = (async () => {
      try {
        const data = await ec2Call<Record<string, unknown>>(this.creds, "DescribeRegions");
        const regionInfo = data["regionInfo"] as Record<string, unknown> | undefined;
        const items = Array.isArray(regionInfo?.["item"])
          ? (regionInfo["item"] as Record<string, unknown>[])
          : regionInfo?.["item"]
            ? [regionInfo["item"] as Record<string, unknown>]
            : [];
        const names = items
          .map((r) => String(r["regionName"] ?? ""))
          .filter((n): n is string => Boolean(n));
        // Every account has at least one region. An answer naming none is a bad
        // answer, and reading it as the home region would prune every other one.
        if (names.length === 0) {
          throw new Error("AWS DescribeRegions answered without naming a region");
        }
        this.enabledRegionsCache = names;
        return names;
      } catch (err) {
        // A credential without ec2:DescribeRegions runs in a degraded but
        // predictable mode, on just the home region. Anything else (a throttle,
        // a 5xx, an expired key) has to fail, uncached, or this sync would
        // prune every other region.
        if (classifyAwsFailure(err) !== "refused") throw err;
        const result = [this.creds.region];
        this.enabledRegionsCache = result;
        return result;
      } finally {
        this.enabledRegionsPromise = null;
      }
    })();
    return this.enabledRegionsPromise;
  }

  private static readonly LISTERS: Record<
    string,
    (ctx: ListerContext, accountId: string) => Promise<ResourceInstance[]>
  > = {
    "ec2-instance": listEC2Instances,
    "ebs-volume": listEBSVolumes,
    vpc: listVPCs,
    "eks-cluster": listEKSClusters,
    "rds-instance": listRDSInstances,
    "s3-bucket": listS3Buckets,
    "lambda-function": listLambdaFunctions,
    "ecs-service": listECSServices,
    "dynamodb-table": listDynamoDBTables,
    "elasticache-cluster": listElastiCacheClusters,
    "elasticache-serverless-cache": listElastiCacheServerlessCaches,
    "sqs-queue": listSQSQueues,
    "sns-topic": listSNSTopics,
    "ecr-repository": listECRRepositories,
    "secrets-manager-secret": listSecretsManagerSecrets,
    "cloudfront-distribution": listCloudFrontDistributions,
    "iam-user": listIAMUsers,
    "route53-hosted-zone": listRoute53HostedZones,
    "route53-record-set": listRoute53RecordSets,
    alb: listALBs,
    "classic-elb": listClassicELBs,
    "target-group": listTargetGroups,
    "auto-scaling-group": listAutoScalingGroups,
    "iam-role": listIAMRoles,
    "security-group": listSecurityGroups,
    subnet: listSubnets,
    "route-table": listRouteTables,
    "nat-gateway": listNATGateways,
    "elastic-ip": listElasticIPs,
    "step-function": listStepFunctions,
    "eventbridge-rule": listEventBridgeRules,
    "kinesis-stream": listKinesisStreams,
    "redshift-cluster": listRedshiftClusters,
    "rds-cluster": listRDSClusters,
    "opensearch-domain": listOpenSearchDomains,
    "acm-certificate": listACMCertificates,
    "waf-web-acl": listWAFWebACLs,
    "codebuild-project": listCodeBuildProjects,
    "codepipeline-pipeline": listCodePipelines,
    "cloudformation-stack": listCloudFormationStacks,
    "ssm-parameter": listSSMParameters,
    "efs-file-system": listEFSFileSystems,
    "api-gateway": listAPIGateways,
    "cloudwatch-alarm": listCloudWatchAlarms,
    "cloudwatch-log-group": listCloudWatchLogGroups,
    "apprunner-service": listAppRunnerServices,
    "glue-database": listGlueDatabases,
    "internet-gateway": listInternetGateways,
    "cloudtrail-trail": listCloudTrailTrails,
    "msk-cluster": listMSKClusters,
    "neptune-cluster": listNeptuneClusters,
    "documentdb-cluster": listDocumentDBClusters,
    "db-subnet-group": listDBSubnetGroups,
    "mq-broker": listMQBrokers,
    "batch-job-queue": listBatchJobQueues,
    "sagemaker-endpoint": listSageMakerEndpoints,
    "bedrock-model": listBedrockModels,
    "route53-health-check": listRoute53HealthChecks,
    "cognito-user-pool": listCognitoUserPools,
    "backup-vault": listBackupVaults,
    "kms-key": listKMSKeys,
    "ec2-key-pair": listEC2KeyPairs,
    "iam-server-certificate": listIAMServerCertificates,
    "transfer-server": listTransferServers,
    "api-gateway-domain": listAPIGatewayDomains,
  };

  verifyCredentials(): PluginEffect<PreflightResult> {
    return attempt(async () => {
      return runAwsPreflight(this.creds);
    });
  }

  /** EC2 Query API calls for CI jobs, signed for the region asked. */
  private readonly ciCall: Ec2Call = <T>(
    region: string,
    action: string,
    params?: Record<string, string>,
  ) => ec2Call<T>(this.credsFor(region), action, params);

  /** Everything the CI executors call AWS through, bound to this connection. */
  private get ciCalls(): AwsCiCalls {
    return {
      ec2: this.ciCall,
      json: <T>(region: string, service: string, target: string, body: object) =>
        jsonCall<T>(this.credsFor(region), service, target, body as Record<string, unknown>),
      query: <T>(
        service: string,
        action: string,
        version: string,
        params?: Record<string, string>,
      ) => queryPostCall<T>(this.creds, service, action, version, params),
      simulate: (actions, resource) => simulateCallerActions(this.creds, actions, resource),
    };
  }

  ciPreflight(kind: CiExecutorKind, region?: string): PluginEffect<CiPreflightResult> {
    return attempt(() => {
      const where = region ?? this.creds.region;
      if (kind === "container") return ecsPreflight(this.ciCalls, where);
      if (kind === "build") return codebuildPreflight(this.ciCalls, where);
      return ciPreflight(this.ciCall, this.creds.region, kind, region);
    });
  }

  ciStart(spec: CiStartSpec): PluginEffect<CiHandle> {
    return attempt(() => {
      const region = spec.region ?? this.creds.region;
      if (spec.kind === "container") return ecsStart(this.ciCalls, region, spec);
      if (spec.kind === "build") return codebuildStart(this.ciCalls, region, spec);
      return ciStart(this.ciCall, this.creds.region, spec);
    });
  }

  ciStatus(handle: CiHandle): PluginEffect<CiComputeStatus> {
    return attempt(() => {
      const region = handle.region ?? this.creds.region;
      const kind = handle.data?.["kind"];
      if (kind === "container") return ecsStatus(this.ciCalls, region, handle);
      if (kind === "build") return codebuildStatus(this.ciCalls, region, handle);
      return ciStatus(this.ciCall, this.creds.region, handle);
    });
  }

  ciTeardown(handle: CiHandle): PluginEffect<void> {
    return attempt(() => {
      const region = handle.region ?? this.creds.region;
      const kind = handle.data?.["kind"];
      if (kind === "container") return ecsTeardown(this.ciCalls, region, handle);
      if (kind === "build") return codebuildTeardown(this.ciCalls, region, handle);
      return ciTeardown(this.ciCall, this.creds.region, handle);
    });
  }

  ciListTagged(tagKey: string, regions: readonly string[]): PluginEffect<CiTaggedCompute[]> {
    return attempt(() =>
      awsCiListTagged(this.ciCall, this.ciCalls, this.creds.region, tagKey, regions),
    );
  }

  /** STS session credentials for a CI job (`manifest.ciCredential`, `ci-credential.ts`). */
  lendCiCredential(request: CiCredentialRequest): PluginEffect<CiLentMaterial> {
    return attempt(() =>
      lendAwsSession(
        async (seconds) => {
          // The home region's endpoint: its sessions work in every region,
          // opt-in ones included, which the global endpoint's do not by
          // default.
          const host = stsHost(this.creds.region);
          const res = await fetchSigned({
            method: "POST",
            url: `https://${host}/`,
            headers: { Host: host, "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              Action: "GetSessionToken",
              Version: "2011-06-15",
              DurationSeconds: String(seconds),
            }).toString(),
            service: "sts",
            credentials: this.creds,
          });
          return sessionFromResponse(parseXml(await res.text()));
        },
        this.creds.region,
        request,
      ),
    );
  }

  /** Everything a hosting deploy calls AWS through (`deploy-lambda.ts`), bound to this connection. */
  private get deployCalls(): AwsDeployCalls {
    return liveDeployCalls(this.creds);
  }

  deployPreflight(target: string, region?: string): PluginEffect<DeployPreflightResult> {
    return attempt(() => lambdaPreflight(this.deployCalls, target, region));
  }

  deployVersion(spec: DeploySpec): PluginEffect<DeployedVersion> {
    return attempt(() => lambdaDeployVersion(this.deployCalls, spec));
  }

  deployInvokeDetails(version: DeployedVersion): PluginEffect<DeployInvokeDetails> {
    return attempt(async () => lambdaInvokeDetails(version));
  }

  deployPromote(version: DeployedVersion): PluginEffect<void> {
    return attempt(() => lambdaPromote(this.deployCalls, version));
  }

  deployPrune(version: DeployedVersion): PluginEffect<void> {
    return attempt(() => lambdaPrune(this.deployCalls, version));
  }

  deployTeardown(target: string, region: string, name: string): PluginEffect<void> {
    return attempt(() => lambdaTeardown(this.deployCalls, target, region, name));
  }

  deployListTagged(
    tagKey: string,
    regions: readonly string[],
  ): PluginEffect<DeployTaggedVersion[]> {
    return attempt(() => lambdaListTagged(this.deployCalls, tagKey, regions));
  }

  deployRouterCredentials(version: DeployedVersion): PluginEffect<DeployRouterCredentials> {
    return attempt(() => lambdaRouterCredentials(this.deployCalls, version));
  }

  listResources(
    typeId: string,
    accountId: string,
    opts?: { regionHint?: string },
  ): PluginEffect<ResourceInstance[]> {
    return attempt(async () => {
      const lister = AWSClient.LISTERS[typeId];
      if (!lister) throw new Error(`AWS plugin: unknown resource type "${typeId}"`);

      // Global resources have no concept of region: list them once. Home-region
      // types are regional but only meaningful where the playground runs.
      if (AWSClient.GLOBAL_TYPES.has(typeId) || AWSClient.HOME_REGION_TYPES.has(typeId)) {
        try {
          return await lister(this.ctxFor(this.creds.region), accountId);
        } catch (err) {
          // One region is the whole type here, so its refusal is the whole type
          // refused: keep the stored rows, as a fan-out does when every region refuses.
          if (!isRegionUnavailable(err)) throw err;
          reportTypeUnread(err);
          return [];
        }
      }

      // When the host knows the caller only cares about one region (e.g. the
      // create-form resource picker after the user has selected a region), skip
      // the fan-out entirely. Spinning up DescribeVpcs/DescribeSecurityGroups in
      // 30 regions to populate a picker for a single-region resource is the #1
      // cause of "Loading resources..." spinning forever.
      if (opts?.regionHint) {
        return lister(this.ctxFor(opts.regionHint), accountId);
      }

      const { rows, failure, refusal } = await this.listAcrossRegions(lister, accountId, {
        stopAtFailure: true,
      });
      if (failure !== undefined) throw failure;
      if (refusal !== undefined) reportTypeUnread(refusal);
      return rows;
    });
  }

  /**
   * Fan a regional lister out across every enabled region, in bounded-concurrency
   * batches so a single refresh of a sparsely populated account doesn't open 30
   * sockets at once.
   *
   * A region this credential cannot use (an SCP deny, no endpoint for the service
   * there) holds no rows it may see, so it reads as none. Any other failure is the
   * `failure`, because the rows it did not return are not gone. `refusal` is set when
   * no region answered at all, which says nothing about whether rows exist.
   */
  private async listAcrossRegions(
    lister: (ctx: ListerContext, accountId: string) => Promise<ResourceInstance[]>,
    accountId: string,
    options: { stopAtFailure: boolean },
  ): Promise<{ rows: ResourceInstance[]; failure?: unknown; refusal?: unknown }> {
    const regions = await this.getEnabledRegions();
    const rows: ResourceInstance[] = [];
    const concurrency = AWSClient.REGION_FANOUT_CONCURRENCY;
    let answered = 0;
    let refusal: unknown;
    let failure: unknown;
    for (let i = 0; i < regions.length; i += concurrency) {
      const batch = regions.slice(i, i + concurrency);
      const settled = await Promise.allSettled(
        batch.map((region) => lister(this.ctxFor(region), accountId)),
      );
      for (const s of settled) {
        if (s.status === "fulfilled") {
          answered++;
          for (const row of s.value) rows.push(row);
        } else if (isRegionUnavailable(s.reason)) {
          refusal = s.reason;
        } else {
          failure ??= s.reason;
        }
      }
      if (failure !== undefined && options.stopAtFailure) return { rows, failure };
    }
    if (failure !== undefined) return { rows, failure };
    return answered === 0 ? { rows, refusal } : { rows };
  }

  getResource(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      const lister = AWSClient.LISTERS[typeId];
      if (
        !lister ||
        AWSClient.GLOBAL_TYPES.has(typeId) ||
        AWSClient.HOME_REGION_TYPES.has(typeId)
      ) {
        const all = await runPluginEffect(this.listResources(typeId, accountId));
        const found = all.find((r) => r.id === resourceId);
        if (!found) throw new Error(`AWS plugin: resource ${typeId}/${resourceId} not found`);
        return found;
      }
      // One row is wanted, so a throttle in some other region does not matter
      // unless the row was not found: then it may be what hid it.
      const { rows, failure, refusal } = await this.listAcrossRegions(lister, accountId, {
        stopAtFailure: false,
      });
      const found = rows.find((r) => r.id === resourceId);
      if (found) return found;
      if (failure !== undefined) throw failure;
      if (refusal !== undefined) throw refusal;
      throw new Error(`AWS plugin: resource ${typeId}/${resourceId} not found`);
    });
  }

  attachResource(
    sourceTypeId: string,
    sourceResourceId: string,
    targetTypeId: string,
    targetResourceId: string,
    accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      return attachResourceImpl(
        {
          creds: this.creds,
          credsFor: (region: string) => this.credsFor(region),
          getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)),
        },
        sourceTypeId,
        sourceResourceId,
        targetTypeId,
        targetResourceId,
        accountId,
      );
    });
  }

  /**
   * On-demand hourly price of the instance types an EKS cluster's managed node
   * groups run. Handed to the Kubernetes peer so it can derive per-namespace
   * and per-workload cost.
   *
   * These are published list prices, not billed amounts (Savings Plans,
   * Reserved Instances and Spot all move the real number) so the payload is
   * marked `list-price` and the UI hedges it accordingly. Never throws: the
   * host resolves every credentialMapping before building the peer client, so
   * a pricing-API hiccup must not take the whole Kubernetes tab down.
   *
   * Shape is the JSON that `kubernetes/src/node-rates.ts` parses.
   */
  private async eksNodeHourlyRates(resourceId: string, accountId: string): Promise<string> {
    const cluster = await runPluginEffect(this.getResource("eks-cluster", resourceId, accountId));
    const types = String(cluster.fields["instanceTypes"] ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (types.length === 0) return "";

    const region = String(cluster.fields["region"] ?? "") || this.creds.region;
    const monthly = await fetchEc2MonthlyPrices(this.creds, region, types, this.instancePricing);
    const byInstanceType: Record<string, number> = {};
    for (const [type, price] of Object.entries(monthly)) {
      byInstanceType[type] = price / PRICING_HOURS_PER_MONTH;
    }
    if (Object.keys(byInstanceType).length === 0) return "";

    return JSON.stringify({
      currency: "USD",
      source: "list-price",
      byInstanceType,
      byNodeName: {},
    });
  }

  resolveOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<string> {
    return attempt(async () => {
      if (outputKey === "nodeHourlyRates") {
        if (typeId !== "eks-cluster") return "";
        return this.eksNodeHourlyRates(resourceId, accountId).catch(() => "");
      }
      return resolveOutputImpl(
        {
          creds: this.creds,
          credsFor: (region: string) => this.credsFor(region),
          getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)),
          exportCredential: (t, r, a, f) => runPluginEffect(this.exportCredential(t, r, a, f)),
        },
        typeId,
        resourceId,
        outputKey,
        accountId,
      );
    });
  }

  fetchDashboardStats(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<DashboardStat[]> {
    return attempt(async () => {
      const resource = await runPluginEffect(
        this.getResource(resourceTypeId, resourceId, accountId),
      );
      return fetchDashboardStatsImpl(resource, resourceTypeId);
    });
  }

  fetchMetricSeries(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    timeRange?: { startMs: number; endMs: number },
  ): PluginEffect<MetricSeries[]> {
    return attempt(async () => {
      const resource = await runPluginEffect(
        this.getResource(resourceTypeId, resourceId, accountId),
      );
      const region = String(resource.fields["region"] ?? this.creds.region);
      return fetchMetricSeriesImpl(this.credsFor(region), resource, resourceTypeId, timeRange);
    });
  }

  fetchCostData(_accountId: string, range: CostFetchRange): PluginEffect<CostFetchResult> {
    return attempt(async () => {
      const result = await fetchAwsCostData(this.creds, range);
      // Normalized AI dimensions on Bedrock lines, so invocation logs can be
      // reconciled against them. See plugin-base `ai-requests.ts`.
      return {
        ...result,
        rows: withAiCostTags(result.rows, (row) => classifyAwsCostRow(row.service)),
      };
    });
  }

  listAiRequestLogLocations(
    _accountId: string,
    sourceKindId: string,
  ): PluginEffect<AiRequestLogLocation[]> {
    return attempt(async () => {
      return listAwsAiRequestLogLocations(this.creds, sourceKindId);
    });
  }

  fetchAiRequestLogs(
    _accountId: string,
    range: AiRequestLogFetchRange,
  ): PluginEffect<AiRequestLogFetchResult> {
    return attempt(async () => {
      return fetchAwsAiRequestLogs(this.creds, range);
    });
  }

  /**
   * One closed UTC day of aggregated VPC flow pairs.
   *
   * Scoped to the credential's own region rather than fanned out across every
   * enabled region, unlike `fetchCommitments`. Each region's flow logs are a
   * separate log group and each query is billed to the customer per GB scanned,
   * so a silent fan-out would multiply a cost the user did not agree to by the
   * number of regions they have ever touched. A second account on the same
   * credentials in another region collects that region.
   */
  fetchNetworkFlows(
    _accountId: string,
    range: NetworkFlowFetchRange,
  ): PluginEffect<NetworkFlowFetchResult> {
    return attempt(async () => {
      return fetchAwsNetworkFlows(
        this.creds,
        range.day,
        AWS_NETWORK_FLOW_CAPABILITY.maxPairsPerDay,
        range.signal,
      );
    });
  }

  listBusinessMetricSourceOptions(
    _accountId: string,
    fieldKey: string,
    params: Record<string, string>,
  ): PluginEffect<BusinessMetricSourceOption[]> {
    return attempt(async () => {
      return listCloudWatchSourceOptions(
        (region) => this.credsFor(region),
        this.creds.region,
        fieldKey,
        params,
      );
    });
  }

  runBusinessMetricSource(
    _accountId: string,
    params: Record<string, string>,
    range: BusinessMetricSourceRange,
  ): PluginEffect<BusinessMetricSourceResult> {
    return attempt(async () => {
      return runCloudWatchSource(
        (region) => this.credsFor(region),
        this.creds.region,
        params,
        range,
      );
    });
  }

  /**
   * Extended-support surcharges Cost Explorer billed over `range`; see
   * `extended-support.ts` for how usage types are placed on resource types.
   */
  fetchExtendedSupportCharges(
    _accountId: string,
    range: { start: string; end: string },
  ): PluginEffect<ExtendedSupportCharge[]> {
    return attempt(async () => {
      return fetchAwsExtendedSupportCharges(this.creds, range);
    });
  }

  fetchCommitments(_accountId: string): PluginEffect<CommitmentRecord[]> {
    return attempt(async () => {
      // EC2/RDS reservations are regional: fan out across every enabled region
      // (commitments.ts bounds the concurrency). Savings Plans are global and
      // fetched once inside.
      const regions = await this.getEnabledRegions();
      return fetchAwsCommitments(this.creds, regions);
    });
  }

  /**
   * Quota readings. Every AWS quota takes two calls: Service Quotas for the
   * ceiling and CloudWatch (or a describe) for the usage, so the transport is
   * injected into `quotas.ts` rather than assembled there; see that module's
   * header for why the fallback to the *default* quota is load-bearing.
   */
  /**
   * Price catalog (EC2): Price List Query API for specs, on-demand and
   * reserved (`pricing:GetProducts`), plus current spot prices from
   * `ec2:DescribeSpotPriceHistory` in the requested region. See
   * `price-catalog.ts`.
   */
  fetchPriceCatalog(request: PriceCatalogRequest): PluginEffect<PriceCatalogResult> {
    return attempt(async () => {
      return fetchAwsPriceCatalog(
        {
          getProducts: (body) => getProducts(this.creds, body),
          describeSpotPriceHistory: (region, params) =>
            ec2Call<Record<string, unknown>>(
              this.credsFor(region),
              "DescribeSpotPriceHistory",
              params,
            ),
        },
        request,
      );
    });
  }

  private jitCtx: AwsJitContext | null = null;

  /** The SigV4 transport the just-in-time access module calls through. */
  private get jit(): AwsJitContext {
    if (this.jitCtx) return this.jitCtx;
    this.jitCtx = {
      call: async <T>(args: {
        host: string;
        service: string;
        region: string;
        target: string;
        body: Record<string, unknown>;
      }): Promise<T> => {
        const res = await fetchSigned({
          method: "POST",
          url: `https://${args.host}/`,
          headers: {
            Host: args.host,
            "Content-Type": "application/x-amz-json-1.1",
            "X-Amz-Target": args.target,
          },
          body: JSON.stringify(args.body),
          service: args.service,
          credentials: { ...this.creds, region: args.region },
        });
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      },
      homeRegion: this.creds.region,
      regions: () => this.getEnabledRegions(),
      callerAccountId: async () => (await getCallerIdentity(this.creds)).account,
    };
    return this.jitCtx;
  }

  listJitScopes(): PluginEffect<JitScope[]> {
    return attempt(async () => {
      return listAwsJitScopes(this.jit);
    });
  }

  listJitRoles(scopeId: string): PluginEffect<JitRole[]> {
    return attempt(async () => {
      return listAwsJitRoles(this.jit, scopeId);
    });
  }

  resolveJitPrincipal(identity: JitIdentity): PluginEffect<JitPrincipal | null> {
    return attempt(async () => {
      return resolveAwsJitPrincipal(this.jit, identity);
    });
  }

  listJitPrincipals(query?: string): PluginEffect<JitPrincipal[]> {
    return attempt(async () => {
      return listAwsJitPrincipals(this.jit, query);
    });
  }

  grantJitAccess(spec: JitGrantSpec): PluginEffect<JitGrantResult> {
    return attempt(async () => {
      return grantAwsJitAccess(this.jit, spec);
    });
  }

  revokeJitAccess(spec: JitGrantSpec): PluginEffect<void> {
    return attempt(async () => {
      return revokeAwsJitAccess(this.jit, spec);
    });
  }

  checkJitAccess(spec: JitGrantSpec): PluginEffect<JitAccessPresence> {
    return attempt(async () => {
      return checkAwsJitAccess(this.jit, spec);
    });
  }

  /**
   * Active Amazon Inspector package findings across every enabled region.
   * Inspector is REST-JSON (`POST /findings/list`) and the plugin carries no
   * Inspector SDK client, so the request is signed directly; see
   * `vulnerabilities.ts` for the region and error handling.
   */
  listVulnerabilityFindings(_accountId: string): PluginEffect<VulnerabilityFinding[]> {
    return attempt(async () => {
      const regions = await this.getEnabledRegions();
      return fetchAwsVulnerabilityFindings({
        regions,
        listFindings: async (region, body) => {
          const host = region.startsWith("cn-")
            ? `inspector2.${region}.amazonaws.com.cn`
            : `inspector2.${region}.amazonaws.com`;
          const res = await fetchSigned({
            method: "POST",
            url: `https://${host}/findings/list`,
            headers: { Host: host, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            service: "inspector2",
            credentials: this.credsFor(region),
          });
          const text = await res.text();
          return (text ? JSON.parse(text) : {}) as InspectorListFindingsResponse;
        },
      });
    });
  }

  fetchIdleFindings(
    _accountId: string,
    request: IdleScanRequest,
  ): PluginEffect<IdleFindingRecord[]> {
    return attempt(async () => {
      return fetchAwsIdleFindings(request, {
        credsFor: (region) => this.credsFor(region),
        homeRegion: this.creds.region,
      });
    });
  }

  fetchQuotas(_accountId: string): PluginEffect<QuotaUsage[]> {
    return attempt(async () => {
      const regions = await this.getEnabledRegions();
      return fetchAwsQuotas({
        regions,
        listServiceQuotas: (region, serviceCode, quotaCode) =>
          jsonCall<AwsListServiceQuotasResponse>(
            this.credsFor(region),
            "servicequotas",
            "ServiceQuotasV20190624.ListServiceQuotas",
            // `QuotaCode` narrows the listing to one quota, which is what keeps
            // this a single unpaginated request: `ec2` alone publishes several
            // hundred quotas and paging them all to find three is the version of
            // this feature that shows up on a rate-limit graph.
            { ServiceCode: serviceCode, QuotaCode: quotaCode, MaxResults: 100 },
          ),
        getDefaultServiceQuota: (region, serviceCode, quotaCode) =>
          jsonCall<AwsGetDefaultServiceQuotaResponse>(
            this.credsFor(region),
            "servicequotas",
            "ServiceQuotasV20190624.GetAWSDefaultServiceQuota",
            { ServiceCode: serviceCode, QuotaCode: quotaCode },
          ),
        usageMetric: (region, usageClass) => this.readVcpuUsage(region, usageClass),
        countAddresses: (region) => this.countEc2Items(region, "DescribeAddresses", "addressesSet"),
        countVpcs: (region) => this.countEc2Items(region, "DescribeVpcs", "vpcSet"),
      });
    });
  }

  /**
   * Max of `AWS/Usage`/`ResourceCount` for one vCPU class over the last hour.
   *
   * `Maximum` is the statistic AWS's own documentation recommends for this
   * metric, and it is the right one for a quota: the ceiling is enforced
   * against the peak, so an average over the window would report an account
   * that briefly filled its quota as comfortably inside it.
   *
   * Returns null when CloudWatch publishes no datapoint: that means the
   * account has never run an instance of the class, which is a different fact
   * from "it is running zero right now" and is why the caller skips the quota
   * rather than storing a 0%.
   */
  private async readVcpuUsage(region: string, usageClass: string): Promise<number | null> {
    const end = new Date();
    const start = new Date(end.getTime() - 60 * 60 * 1000);
    const { datapoints } = await callGetMetricStatistics(this.credsFor(region), {
      Namespace: "AWS/Usage",
      MetricName: "ResourceCount",
      Dimensions: [
        { Name: "Service", Value: "EC2" },
        { Name: "Resource", Value: "vCPU" },
        { Name: "Type", Value: "Resource" },
        { Name: "Class", Value: usageClass },
      ],
      StartTime: start.toISOString(),
      EndTime: end.toISOString(),
      Period: 300,
      Statistics: ["Maximum"],
    });
    let max: number | null = null;
    for (const point of datapoints) {
      const value = Number(point["Maximum"]);
      if (!Number.isFinite(value)) continue;
      max = max === null ? value : Math.max(max, value);
    }
    return max;
  }

  /** Count the members of an EC2 Query-API result set (`DescribeVpcs` → `vpcSet`). */
  private async countEc2Items(region: string, action: string, setKey: string): Promise<number> {
    const data = await ec2Call<Record<string, unknown>>(this.credsFor(region), action);
    const container = data[setKey] as Record<string, unknown> | undefined;
    return ensureArray(container?.["item"]).length;
  }

  renderDetail(resource: ResourceInstance): DetailViewSchema {
    const region = String(resource.fields["region"] ?? this.creds.region);
    // Every type `fetchMetricSeries` handles declares `supportsMetrics`, so
    // the Metrics tab is derived from the declaration rather than restated
    // per type. `makeMetricsContext` defaults to the last hour.
    const detail = withMetricsCapability(
      renderDetailImpl(resource, this.resourceTypes, region),
      this.resourceTypes,
      resource.resourceTypeId,
      3_600_000,
    );
    if (AWS_LOG_TYPES.has(resource.resourceTypeId)) detail.logs = { defaultTailLines: 200 };
    const instancePricing = awsInstancePricing(resource, region);
    if (instancePricing) detail.instancePricing = instancePricing;
    return detail;
  }

  getLogs(
    typeId: string,
    resourceId: string,
    accountId: string,
    params: LogsFetchParams,
  ): PluginEffect<LogsFetchResult> {
    return attempt(async () => {
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      const region = String(resource.fields["region"] ?? this.creds.region);
      return getAwsLogs(this.credsFor(region), resource, typeId, params);
    });
  }

  renderSidebarItem(resource: ResourceInstance): SidebarItemSchema {
    return renderSidebarItemImpl(resource);
  }

  uploadStorageObject(bucket: string, key: string, file: File): PluginEffect<void> {
    return attempt(async () => {
      return uploadStorageObject(this.creds, bucket, key, file);
    });
  }

  listStorageObjects(bucket: string, prefix: string): PluginEffect<StorageObject[]> {
    return attempt(async () => {
      return listStorageObjects(this.creds, bucket, prefix);
    });
  }

  makeStorageFolder(bucket: string, key: string): PluginEffect<void> {
    return attempt(async () => {
      return makeStorageFolder(this.creds, bucket, key);
    });
  }

  deleteStorageObject(bucket: string, key: string): PluginEffect<void> {
    return attempt(async () => {
      return deleteStorageObject(this.creds, bucket, key);
    });
  }

  listArtifacts(
    typeId: string,
    resourceId: string,
    accountId: string,
    params?: { pageToken?: string; prefix?: string },
  ): PluginEffect<{ items: ArtifactEntry[]; nextPageToken?: string }> {
    return attempt(async () => {
      if (typeId !== "ecr-repository") {
        throw new Error(`listArtifacts not supported for type ${typeId}`);
      }
      const repositoryName = resourceId.split(":").pop() ?? resourceId;
      const body: Record<string, unknown> = {
        repositoryName,
        maxResults: 50,
      };
      if (params?.pageToken) body["nextToken"] = params.pageToken;
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      const region = String(resource.fields["region"] ?? this.creds.region);
      const data = await jsonCall<{
        imageDetails?: Array<Record<string, unknown>>;
        nextToken?: string;
      }>(this.credsFor(region), "ecr", "AmazonEC2ContainerRegistry_V20150921.DescribeImages", body);
      const items: ArtifactEntry[] = (data.imageDetails ?? []).map((img) => {
        const tags = Array.isArray(img["imageTags"]) ? (img["imageTags"] as string[]) : undefined;
        const entry: ArtifactEntry = {
          name: repositoryName,
        };
        const firstTag = tags?.[0];
        if (tags && tags.length > 0) {
          entry.tags = tags;
          if (firstTag) entry.version = firstTag;
        }
        if (img["imageDigest"]) entry.digest = String(img["imageDigest"]);
        if (img["imageSizeInBytes"] != null) entry.sizeBytes = Number(img["imageSizeInBytes"]);
        if (img["imagePushedAt"]) entry.updatedAt = String(img["imagePushedAt"]);
        if (img["artifactMediaType"]) entry.mediaType = String(img["artifactMediaType"]);
        return entry;
      });
      const prefix = params?.prefix?.trim();
      const filtered = prefix
        ? items.filter(
            (i) =>
              i.name.includes(prefix) ||
              (i.tags ?? []).some((t) => t.includes(prefix)) ||
              (i.digest ?? "").includes(prefix),
          )
        : items;
      const result: { items: ArtifactEntry[]; nextPageToken?: string } = { items: filtered };
      if (data.nextToken) result.nextPageToken = data.nextToken;
      return result;
    });
  }

  getCreateConfig(typeId: string, parentResourceId?: string): PluginEffect<CreateResourceConfig> {
    return attempt(async () => {
      return awsGetCreateConfig(this.createCtx, typeId, parentResourceId);
    });
  }

  createResource(
    typeId: string,
    accountId: string,
    fields: Record<string, string>,
    parentResourceId?: string,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      return awsCreateResource(this.createCtx, typeId, accountId, fields, parentResourceId);
    });
  }

  updateResource(
    typeId: string,
    resourceId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance> {
    return attempt(async () => {
      if (typeId === "route53-record-set") {
        // Merge the changed field(s) over the current record, then UPSERT the
        // whole record set (Route 53 has no partial update). `value` is the
        // create-form key; the stored resource field is `values`.
        const current = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const cur = current.fields;
        const hostedZoneId = String(cur["hostedZoneId"] ?? "");
        const recordName = String(cur["name"] ?? "");
        const recordType = String(cur["type"] ?? "A");
        const ttl = String(cur["ttl"] ?? "300");
        const value = fields["value"] ?? String(cur["values"] ?? "");
        const host = hostForService(this.creds, "route53");
        const url = `https://${host}/2013-04-01/hostedzone/${hostedZoneId}/rrset`;
        const bodyXml = [
          `<?xml version="1.0" encoding="UTF-8"?>`,
          `<ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/">`,
          `<ChangeBatch><Changes><Change>`,
          `<Action>UPSERT</Action>`,
          `<ResourceRecordSet>`,
          `<Name>${recordName}</Name>`,
          `<Type>${recordType}</Type>`,
          `<TTL>${ttl}</TTL>`,
          `<ResourceRecords><ResourceRecord><Value>${value}</Value></ResourceRecord></ResourceRecords>`,
          `</ResourceRecordSet>`,
          `</Change></Changes></ChangeBatch>`,
          `</ChangeResourceRecordSetsRequest>`,
        ].join("");
        await fetchSigned({
          method: "POST",
          url,
          headers: { Host: host, "Content-Type": "application/xml" },
          body: bodyXml,
          service: "route53",
          credentials: this.creds,
        });
        return {
          ...current,
          fields: { ...cur, values: value },
          updatedAt: new Date().toISOString(),
        };
      }

      if (typeId === "ec2-instance") {
        // Edit = change instance type (the right-sizing apply path).
        // ModifyInstanceAttribute requires the instance to be fully stopped;
        // a running one gets EC2's IncorrectInstanceState, surfaced as-is.
        const instanceType = fields["instanceType"];
        if (!instanceType) {
          throw new Error("AWS plugin: instanceType is the only editable EC2 instance field");
        }
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const instanceId = String(resource.externalId ?? resource.fields["instanceId"] ?? "");
        if (!instanceId) throw new Error("Cannot determine EC2 instance ID");
        const region = String(resource.fields["region"] ?? this.creds.region);
        await ec2Call(this.credsFor(region), "ModifyInstanceAttribute", {
          InstanceId: instanceId,
          "InstanceType.Value": instanceType,
        });
        // Return the resource already in hand with the new type overlaid rather
        // than re-running the multi-region lookup: it halves the API fan-out,
        // and EC2's eventual consistency means an immediate re-describe could
        // still report the old type. The next sync reads the converged truth.
        return {
          ...resource,
          fields: { ...resource.fields, instanceType },
          updatedAt: new Date().toISOString(),
        };
      }

      if (typeId === "lambda-function") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const name = String(resource.externalId ?? resource.fields["name"] ?? "");
        if (!name) throw new Error("Cannot determine the Lambda function name");
        const region = String(resource.fields["region"] ?? this.creds.region);
        const updated = await updateLambdaFunction(this.credsFor(region), name, fields);
        const logging = updated["LoggingConfig"] as Record<string, unknown> | undefined;
        const ephemeral = updated["EphemeralStorage"] as Record<string, unknown> | undefined;
        // Overlay what Lambda echoed back (it returns the full configuration),
        // falling back to the submitted value for anything it left out.
        const overlay: Record<string, string | number | boolean> = { ...fields };
        if (typeof updated["MemorySize"] === "number")
          overlay["memorySize"] = updated["MemorySize"];
        if (typeof updated["Timeout"] === "number") overlay["timeout"] = updated["Timeout"];
        if (typeof updated["Runtime"] === "string") overlay["runtime"] = updated["Runtime"];
        if (typeof ephemeral?.["Size"] === "number")
          overlay["ephemeralStorageMb"] = ephemeral["Size"];
        if (logging) {
          overlay["logFormat"] = String(logging["LogFormat"] ?? "Text");
          overlay["applicationLogLevel"] = String(logging["ApplicationLogLevel"] ?? "");
          overlay["systemLogLevel"] = String(logging["SystemLogLevel"] ?? "");
        }
        return {
          ...resource,
          fields: { ...resource.fields, ...overlay },
          updatedAt: new Date().toISOString(),
        };
      }

      if (typeId === "elasticache-serverless-cache") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const name = String(resource.externalId ?? resource.fields["name"] ?? "");
        if (!name) throw new Error("Cannot determine the serverless cache name");
        const region = String(resource.fields["region"] ?? this.creds.region);
        const params = buildServerlessCacheModifyParams(name, fields, resource.fields);
        await modifyServerlessCache(this.credsFor(region), params);
        return {
          ...resource,
          fields: { ...resource.fields, ...fields, status: "modifying" },
          updatedAt: new Date().toISOString(),
        };
      }

      if (typeId === "kms-key" || typeId === "transfer-server" || typeId === "api-gateway-domain") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const externalId = String(resource.externalId ?? "");
        if (!externalId) throw new Error("Cannot determine which resource to update");
        const creds = this.credsFor(String(resource.fields["region"] ?? this.creds.region));
        if (typeId === "kms-key") await updateKmsKey(creds, externalId, fields);
        else if (typeId === "transfer-server")
          await updateTransferServer(creds, externalId, fields);
        else await updateApiGatewayDomain(creds, fields, resource.fields);
        const overlay: Record<string, string | boolean> = { ...fields };
        if (fields["rotationEnabled"] !== undefined) {
          overlay["rotationEnabled"] = fields["rotationEnabled"] === "true";
        }
        // A Transfer policy is stored once per protocol that uses it.
        if (typeId === "transfer-server" && fields["securityPolicy"]) {
          if (resource.fields["sshKexPolicy"]) overlay["sshKexPolicy"] = fields["securityPolicy"];
          if (resource.fields["ftpsTlsPolicy"]) overlay["ftpsTlsPolicy"] = fields["securityPolicy"];
        }
        return {
          ...resource,
          fields: { ...resource.fields, ...overlay },
          updatedAt: new Date().toISOString(),
        };
      }

      throw new Error(`AWS plugin: updateResource not supported for type "${typeId}"`);
    });
  }

  /**
   * Monthly cost estimate with line items, priced per region through the
   * Price List Query API. Requires `pricing:GetProducts`; without it every
   * rate resolves to null and no estimate is quoted at all.
   */
  estimateCost(typeId: string, fields: Record<string, string>): PluginEffect<CostEstimate | null> {
    return attempt(async () => {
      return estimateAwsCost(this.creds, typeId, fields, this.instancePricing);
    });
  }

  /**
   * Per-region monthly on-demand prices for the size picker, from the instance
   * pricing warehouse. Without one, EC2 falls back to the Price List Query API,
   * which needs the `pricing:GetProducts` permission (the picker shows no price
   * chips if it is missing), and the other types show none.
   */
  getCreateSizePricing(
    typeId: string,
    request: { regionId?: string; sizes: Array<{ id: string }> },
  ): PluginEffect<Record<string, number>> {
    return attempt(async () => {
      const region = request.regionId ?? this.creds.region;
      const sizes = request.sizes.map((s) => s.id);
      if (typeId === "ec2-instance" || typeId === "eks-cluster") {
        return fetchEc2MonthlyPrices(this.creds, region, sizes, this.instancePricing);
      }
      const picker = SIZE_PICKER_PRICING[typeId];
      if (!picker) return {};
      const rates = await fetchInstanceOnDemandRates(this.instancePricing, {
        ...picker,
        region,
        instanceTypes: sizes,
      });
      return Object.fromEntries(
        Object.entries(rates ?? {}).map(([type, hourly]) => [
          type,
          Number((hourly * PRICING_HOURS_PER_MONTH).toFixed(2)),
        ]),
      );
    });
  }

  executeFieldAction(
    typeId: string,
    fieldKey: string,
    actionId: string,
    _accountId: string,
    fields: Record<string, string>,
    actionFields?: Record<string, string>,
  ): PluginEffect<{ value: string; option?: { id: string; label: string } }> {
    return attempt(async () => {
      return executeFieldActionImpl(
        this.creds,
        typeId,
        fieldKey,
        actionId,
        fields,
        actionFields ?? {},
      );
    });
  }

  publishMessage(
    typeId: string,
    resourceId: string,
    accountId: string,
    payload: PublishMessagePayload,
  ): PluginEffect<PublishMessageResult> {
    return attempt(async () => {
      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      const ctx = {
        credsFor: (region: string) => this.credsFor(region),
        defaultRegion: this.creds.region,
        resource: {
          fields: resource.fields,
          ...(resource.externalId !== undefined ? { externalId: resource.externalId } : {}),
          displayName: resource.displayName,
        },
      };
      switch (typeId) {
        case "sqs-queue":
          return publishSqs(ctx, payload);
        case "sns-topic":
          return publishSns(ctx, payload);
        case "kinesis-stream":
          return publishKinesis(ctx, payload);
        case "eventbridge-rule":
          return publishEventBridge(ctx, payload);
        default:
          throw new Error(`AWS plugin: publishMessage not supported for type "${typeId}"`);
      }
    });
  }

  deleteResource(typeId: string, resourceId: string, accountId: string): PluginEffect<void> {
    return attempt(async () => {
      return deleteResourceImpl(
        {
          creds: this.creds,
          credsFor: (region: string) => this.credsFor(region),
          getResource: (t, r, a) => runPluginEffect(this.getResource(t, r, a)),
        },
        typeId,
        resourceId,
        accountId,
      );
    });
  }

  invokeAction(
    typeId: string,
    resourceId: string,
    actionId: string,
    accountId: string,
  ): PluginEffect<void> {
    return attempt(async () => {
      if (typeId === "ec2-instance" && (actionId === "start" || actionId === "stop")) {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const instanceId = String(resource.externalId ?? resource.fields["instanceId"] ?? "");
        if (!instanceId) throw new Error("Cannot determine EC2 instance ID");
        const region = String(resource.fields["region"] ?? this.creds.region);
        await ec2Call(
          this.credsFor(region),
          actionId === "start" ? "StartInstances" : "StopInstances",
          { "InstanceId.1": instanceId },
        );
        return;
      }
      if (typeId === "rds-instance" && (actionId === "start" || actionId === "stop")) {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const dbId = String(resource.externalId ?? resource.fields["dbInstanceId"] ?? "");
        if (!dbId) throw new Error("Cannot determine RDS instance identifier");
        const region = String(resource.fields["region"] ?? this.creds.region);
        await queryPostCall(
          this.credsFor(region),
          "rds",
          actionId === "start" ? "StartDBInstance" : "StopDBInstance",
          "2014-10-31",
          { DBInstanceIdentifier: dbId },
        );
        return;
      }
      throw new Error(`AWS plugin: invokeAction "${actionId}" not supported for type "${typeId}"`);
    });
  }

  executeNoSqlCommand(
    typeId: string,
    resourceId: string,
    accountId: string,
    command: string,
    args: (string | number)[],
  ): PluginEffect<unknown> {
    return attempt(async () => {
      if (typeId === "dynamodb-table") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const tableName = String(resource.fields["tableName"] ?? resource.externalId ?? "");
        const region = String(resource.fields["region"] ?? this.creds.region);
        return executeDynamoDbCommand(this.credsFor(region), tableName, command, args);
      }
      throw new Error(`AWS plugin: executeNoSqlCommand not supported for type "${typeId}"`);
    });
  }

  exportCredential(
    typeId: string,
    resourceId: string,
    accountId: string,
    formatId: string,
  ): PluginEffect<CredentialExport> {
    return attempt(async () => {
      if (typeId === "iam-user" && formatId === "access-key") {
        const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
        const userName = String(resource.externalId ?? resource.fields["userName"] ?? "");
        if (!userName) throw new Error("Cannot determine IAM user name");
        const data = await queryPostCall<Record<string, unknown>>(
          this.creds,
          "iam",
          "CreateAccessKey",
          "2010-05-08",
          { UserName: userName },
        );
        const result = data["CreateAccessKeyResult"] as Record<string, unknown> | undefined;
        const accessKey = (result?.["AccessKey"] as Record<string, unknown>) ?? {};
        const id = String(accessKey["AccessKeyId"] ?? "");
        const secret = String(accessKey["SecretAccessKey"] ?? "");
        if (!id || !secret) throw new Error("AWS returned an empty access key");
        const ini = `[default]\naws_access_key_id=${id}\naws_secret_access_key=${secret}\n`;
        return {
          content: ini,
          filename: `${userName}.credentials`,
          mimeType: "text/plain",
          fields: [
            { label: "Access Key ID", value: id },
            { label: "Secret Access Key", value: secret, sensitive: true, hint: "Only shown once" },
          ],
          warning:
            "Save this secret access key now. AWS will not show it again. If lost, delete this key and create a new one.",
        };
      }
      throw new Error(
        `AWS plugin: exportCredential not supported for type "${typeId}" / format "${formatId}"`,
      );
    });
  }

  getManifest(resourceId: string, accountId: string): PluginEffect<string> {
    return attempt(async () => {
      // Determine the type from the resourceId pattern (accountId:typeId:externalId)
      const parts = resourceId.split(":");
      const typeId = parts[1] ?? "";

      if (typeId === "s3-bucket") {
        const externalId = parts.slice(2).join(":");
        const raw = await getBucketPolicy(this.creds, externalId);
        if (!raw) return "";
        // Pretty-print the JSON so the editor opens nicely formatted.
        try {
          return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          return raw;
        }
      }

      const resource = await runPluginEffect(this.getResource(typeId, resourceId, accountId));
      return JSON.stringify(
        {
          resourceTypeId: resource.resourceTypeId,
          externalId: resource.externalId,
          displayName: resource.displayName,
          fields: resource.fields,
          resolvedOutputs: resource.resolvedOutputs,
        },
        null,
        2,
      );
    });
  }

  applyManifest(resourceId: string, _accountId: string, manifest: string): PluginEffect<void> {
    return attempt(async () => {
      const parts = resourceId.split(":");
      const typeId = parts[1] ?? "";
      if (typeId !== "s3-bucket") {
        throw new Error(`AWS plugin: applyManifest not supported for type "${typeId}"`);
      }
      const externalId = parts.slice(2).join(":");
      return putBucketPolicy(this.creds, externalId, manifest);
    });
  }

  /**
   * Chat with a Bedrock foundation model via the (non-streaming) Converse API.
   * We make a single signed POST to `bedrock-runtime.<region>/model/<id>/
   * converse`: Converse is signed under the `bedrock` service name, same as
   * the control-plane list call. Bedrock's streaming variant uses the binary
   * `application/vnd.amazon.eventstream` framing, so we deliberately use the
   * plain-JSON non-streaming call and surface the whole reply as one delta.
   */
  private async *streamChatMessageIterable(
    typeId: string,
    resourceId: string,
    _accountId: string,
    messages: ChatMessage[],
  ): AsyncGenerator<ChatStreamEvent, void, unknown> {
    if (typeId !== "bedrock-model") {
      yield {
        kind: "error",
        message: `AWS plugin: streamChatMessage not supported for type "${typeId}".`,
      };
      return;
    }
    // resourceId is `${accountId}:bedrock-model:${modelId}`. modelIds contain
    // colons (e.g. `anthropic.claude-3-5-sonnet-20240620-v1:0`), so rejoin
    // everything past the type segment.
    const modelId = resourceId.split(":").slice(2).join(":");
    if (!modelId) {
      yield { kind: "error", message: "Couldn't determine the Bedrock model id." };
      return;
    }

    // Map our ChatMessage[] into Converse's shape: system turns collapse into
    // the top-level `system` array; user/assistant turns become content blocks.
    const systemBlocks = messages
      .filter((m) => m.role === "system")
      .map((m) => ({ text: m.content }));
    const conversation = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: [{ text: m.content }] }));
    const body: Record<string, unknown> = {
      messages: conversation,
      inferenceConfig: { maxTokens: 1024 },
      ...(systemBlocks.length > 0 ? { system: systemBlocks } : {}),
    };

    const host = `bedrock-runtime.${this.creds.region}.amazonaws.com`;
    let res: Response;
    try {
      res = await fetchSigned({
        method: "POST",
        url: `https://${host}/model/${encodeURIComponent(modelId)}/converse`,
        headers: { Host: host, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        service: "bedrock",
        credentials: this.creds,
      });
    } catch (err) {
      yield { kind: "error", message: err instanceof Error ? err.message : String(err) };
      return;
    }

    let parsed: {
      output?: { message?: { content?: Array<{ text?: string }> } };
      usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
    };
    try {
      parsed = (await res.json()) as typeof parsed;
    } catch (err) {
      yield { kind: "error", message: err instanceof Error ? err.message : String(err) };
      return;
    }

    const text = (parsed.output?.message?.content ?? []).map((block) => block.text ?? "").join("");
    yield { kind: "delta", text };

    // exactOptionalPropertyTypes is on, so only attach usage keys that the
    // response actually carried rather than assigning `undefined`.
    const usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } = {};
    if (typeof parsed.usage?.inputTokens === "number") usage.inputTokens = parsed.usage.inputTokens;
    if (typeof parsed.usage?.outputTokens === "number") {
      usage.outputTokens = parsed.usage.outputTokens;
    }
    if (typeof parsed.usage?.totalTokens === "number") usage.totalTokens = parsed.usage.totalTokens;

    yield {
      kind: "done",
      message: { role: "assistant", content: text },
      ...(Object.keys(usage).length > 0 ? { usage } : {}),
    };
  }

  streamChatMessage(
    typeId: string,
    resourceId: string,
    _accountId: string,
    messages: ChatMessage[],
  ) {
    return attemptStream(() =>
      this.streamChatMessageIterable(typeId, resourceId, _accountId, messages),
    );
  }
}
