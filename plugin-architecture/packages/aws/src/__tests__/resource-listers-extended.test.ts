import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ListerContext } from "../resource-listers.js";

const fetchSigned = vi.fn();
vi.mock("../signed-request.js", () => ({ fetchSigned: (...a: unknown[]) => fetchSigned(...a) }));

import {
  listRoute53HostedZones,
  listRoute53RecordSets,
  listRoute53HealthChecks,
  listALBs,
  listClassicELBs,
  listTargetGroups,
  listSecurityGroups,
  listSubnets,
  listRouteTables,
  listNATGateways,
  listElasticIPs,
  listInternetGateways,
  listAutoScalingGroups,
  listAppRunnerServices,
  listBatchJobQueues,
  listSageMakerEndpoints,
  listBedrockModels,
  listKinesisStreams,
  listMSKClusters,
  listMQBrokers,
  listEventBridgeRules,
  listStepFunctions,
  listRedshiftClusters,
  listRDSClusters,
  listOpenSearchDomains,
  listNeptuneClusters,
  listDocumentDBClusters,
  listDBSubnetGroups,
  listEFSFileSystems,
  listCloudWatchAlarms,
  listCloudWatchLogGroups,
  listCloudTrailTrails,
  listBackupVaults,
  listIAMRoles,
  listACMCertificates,
  listWAFWebACLs,
  listSSMParameters,
  listCognitoUserPools,
  listCodeBuildProjects,
  listCodePipelines,
  listCloudFormationStacks,
  listGlueDatabases,
  listAPIGateways,
} from "../resource-listers-extended.js";
import { parseXml } from "../xml.js";

interface MockResponses {
  ec2?: (action: string) => unknown;
  json?: (service: string, target: string, body: Record<string, unknown>) => unknown;
  jsonGet?: (service: string, path: string) => unknown;
  ec2Query?: (
    service: string,
    action: string,
    version: string,
    params: Record<string, string>,
  ) => unknown;
  restJson?: (service: string, path: string) => unknown;
  xmlGet?: (service: string, path?: string) => unknown;
}

function makeCtx(r: MockResponses): ListerContext {
  return {
    ec2: vi.fn(async (action) => r.ec2?.(action) ?? {}) as never,
    json: vi.fn(async (service, target, body) => r.json?.(service, target, body) ?? {}) as never,
    jsonGet: vi.fn(async (service, path) => r.jsonGet?.(service, path) ?? {}) as never,
    restJson: vi.fn(async (service, path) => r.restJson?.(service, path) ?? {}) as never,
    ec2Query: vi.fn(
      async (service, action, version, params) =>
        r.ec2Query?.(service, action, version, params ?? {}) ?? {},
    ) as never,
    xmlGet: vi.fn(async (service, path) => r.xmlGet?.(service, path) ?? {}) as never,
    id: (a, t, e) => `${a}:${t}:${e}`,
    now: () => "2020-01-01T00:00:00Z",
    region: "us-east-1",
    creds: { accessKeyId: "AKIA", secretAccessKey: "s", region: "us-east-1" },
  };
}

beforeEach(() => fetchSigned.mockReset());

/**
 * Route 53 is REST-XML. These listers used to call `jsonGet` and were tested
 * with hand-written JSON that AWS never returns, so the suite passed while
 * every real poll threw on the `<?xml` prefix. Everything here goes through the
 * real `parseXml` against documented response shapes.
 */
const LIST_HOSTED_ZONES_XML = `<?xml version="1.0"?>
<ListHostedZonesResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/">
  <HostedZones>
    <HostedZone>
      <Id>/hostedzone/Z1</Id>
      <Name>ex.com.</Name>
      <CallerReference>ref-1</CallerReference>
      <Config><Comment>c</Comment><PrivateZone>true</PrivateZone></Config>
      <ResourceRecordSetCount>3</ResourceRecordSetCount>
    </HostedZone>
    <HostedZone>
      <Id>/hostedzone/Z2</Id>
      <Name>other.com.</Name>
      <CallerReference>ref-2</CallerReference>
      <Config><PrivateZone>false</PrivateZone></Config>
      <ResourceRecordSetCount>1</ResourceRecordSetCount>
    </HostedZone>
  </HostedZones>
  <IsTruncated>false</IsTruncated>
  <MaxItems>100</MaxItems>
</ListHostedZonesResponse>`;

const LIST_RRSET_XML = `<?xml version="1.0"?>
<ListResourceRecordSetsResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/">
  <ResourceRecordSets>
    <ResourceRecordSet>
      <Name>a.ex.com.</Name>
      <Type>A</Type>
      <TTL>300</TTL>
      <ResourceRecords>
        <ResourceRecord><Value>1.2.3.4</Value></ResourceRecord>
        <ResourceRecord><Value>5.6.7.8</Value></ResourceRecord>
      </ResourceRecords>
    </ResourceRecordSet>
    <ResourceRecordSet>
      <Name>solo.ex.com.</Name>
      <Type>CNAME</Type>
      <TTL>60</TTL>
      <ResourceRecords>
        <ResourceRecord><Value>target.example.net</Value></ResourceRecord>
      </ResourceRecords>
    </ResourceRecordSet>
  </ResourceRecordSets>
  <IsTruncated>false</IsTruncated>
  <MaxItems>100</MaxItems>
</ListResourceRecordSetsResponse>`;

const LIST_HEALTH_CHECKS_XML = `<?xml version="1.0"?>
<ListHealthChecksResponse xmlns="https://route53.amazonaws.com/doc/2013-04-01/">
  <HealthChecks>
    <HealthCheck>
      <Id>hc1</Id>
      <CallerReference>ref</CallerReference>
      <HealthCheckConfig>
        <Type>HTTP</Type>
        <FullyQualifiedDomainName>ex.com</FullyQualifiedDomainName>
        <Port>80</Port>
        <RequestInterval>30</RequestInterval>
        <FailureThreshold>3</FailureThreshold>
      </HealthCheckConfig>
    </HealthCheck>
  </HealthChecks>
  <IsTruncated>false</IsTruncated>
  <MaxItems>100</MaxItems>
</ListHealthChecksResponse>`;

describe("dns listers", () => {
  it("listRoute53HostedZones parses the XML response over xmlGet", async () => {
    const ctx = makeCtx({ xmlGet: () => parseXml(LIST_HOSTED_ZONES_XML) });
    const out = await listRoute53HostedZones(ctx, "acct");

    expect(out).toHaveLength(2);
    expect(out[0]!.externalId).toBe("Z1");
    expect(out[0]!.displayName).toBe("ex.com.");
    expect(out[0]!.fields).toMatchObject({
      hostedZoneId: "Z1",
      recordCount: 3,
      isPrivate: true,
      comment: "c",
    });
    expect(out[1]!.fields.isPrivate).toBe(false);
    // The bug: jsonGet against an XML API threw on every poll.
    expect(ctx.jsonGet).not.toHaveBeenCalled();
    expect(ctx.xmlGet).toHaveBeenCalledWith("route53", "/2013-04-01/hostedzone?maxitems=100");
  });

  it("listRoute53HostedZones handles a single zone parsing as a bare object", async () => {
    const singleXml = `<?xml version="1.0"?>
<ListHostedZonesResponse><HostedZones><HostedZone>
  <Id>/hostedzone/ZONLY</Id><Name>solo.com.</Name>
  <Config><PrivateZone>false</PrivateZone></Config>
  <ResourceRecordSetCount>0</ResourceRecordSetCount>
</HostedZone></HostedZones></ListHostedZonesResponse>`;
    const ctx = makeCtx({ xmlGet: () => parseXml(singleXml) });
    const out = await listRoute53HostedZones(ctx, "acct");
    expect(out.map((z) => z.externalId)).toEqual(["ZONLY"]);
  });

  it("listRoute53RecordSets joins multi-value records and unwraps single ones", async () => {
    const ctx = makeCtx({
      xmlGet: (_s, path) =>
        path === "/2013-04-01/hostedzone?maxitems=100"
          ? parseXml(LIST_HOSTED_ZONES_XML)
          : parseXml(LIST_RRSET_XML),
    });
    const out = await listRoute53RecordSets(ctx, "acct");

    // Two zones × two records each.
    expect(out).toHaveLength(4);
    expect(out[0]!.fields).toMatchObject({
      name: "a.ex.com.",
      type: "A",
      ttl: 300,
      values: "1.2.3.4, 5.6.7.8",
      hostedZoneId: "Z1",
    });
    expect(out[1]!.fields.values).toBe("target.example.net");
  });

  it("listRoute53RecordSets tolerates a zone whose records fail to list", async () => {
    const ctx = makeCtx({
      xmlGet: (_s, path) => {
        if (path === "/2013-04-01/hostedzone?maxitems=100") return parseXml(LIST_HOSTED_ZONES_XML);
        if (path?.includes("Z1")) throw new Error("AccessDenied");
        return parseXml(LIST_RRSET_XML);
      },
    });
    const out = await listRoute53RecordSets(ctx, "acct");
    expect(out.every((r) => r.fields.hostedZoneId === "Z2")).toBe(true);
    expect(out).toHaveLength(2);
  });

  it("listRoute53HealthChecks parses the XML response", async () => {
    const ctx = makeCtx({ xmlGet: () => parseXml(LIST_HEALTH_CHECKS_XML) });
    const out = await listRoute53HealthChecks(ctx, "acct");
    expect(out[0]!.externalId).toBe("hc1");
    expect(out[0]!.fields).toMatchObject({
      type: "HTTP",
      fqdn: "ex.com",
      port: 80,
      requestInterval: 30,
      failureThreshold: 3,
    });
    expect(ctx.jsonGet).not.toHaveBeenCalled();
  });

  it("returns nothing for an empty hosted-zone response", async () => {
    const emptyXml = `<?xml version="1.0"?>
<ListHostedZonesResponse><HostedZones></HostedZones><IsTruncated>false</IsTruncated></ListHostedZonesResponse>`;
    const ctx = makeCtx({ xmlGet: () => parseXml(emptyXml) });
    expect(await listRoute53HostedZones(ctx, "acct")).toEqual([]);
  });
});

describe("networking listers", () => {
  it("listALBs", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({
        LoadBalancers: {
          member: {
            LoadBalancerName: "lb1",
            Type: "application",
            State: { Code: "active" },
            AvailabilityZones: { member: { ZoneName: "us-east-1a" } },
          },
        },
      }),
    });
    expect((await listALBs(ctx, "acct"))[0]!.fields.name).toBe("lb1");
  });
  it("listALBs reads a real Query response, nested under the Result element", async () => {
    const xml = `<?xml version="1.0"?>
<DescribeLoadBalancersResponse xmlns="http://elasticloadbalancing.amazonaws.com/doc/2015-12-01/">
  <DescribeLoadBalancersResult>
    <LoadBalancers>
      <member>
        <LoadBalancerName>web</LoadBalancerName>
        <LoadBalancerArn>arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/web/50dc6c495c0c9188</LoadBalancerArn>
        <Type>application</Type>
        <State><Code>active</Code></State>
        <CreatedTime>2024-01-02T03:04:05.000Z</CreatedTime>
      </member>
    </LoadBalancers>
  </DescribeLoadBalancersResult>
  <ResponseMetadata><RequestId>x</RequestId></ResponseMetadata>
</DescribeLoadBalancersResponse>`;
    const ctx = makeCtx({ ec2Query: () => parseXml(xml) });
    const [lb] = await listALBs(ctx, "acct");
    expect(lb!.fields).toMatchObject({ name: "web", createdTime: "2024-01-02T03:04:05.000Z" });
    expect(lb!.resolvedOutputs["loadBalancerArn"]).toContain("loadbalancer/app/web/");
  });

  it("listALBs stores the TLS policies of each balancer's listeners", async () => {
    const arn = (name: string) =>
      `arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/${name}/50dc6c495c0c9188`;
    const balancers = `<DescribeLoadBalancersResponse>
  <DescribeLoadBalancersResult>
    <LoadBalancers>
      <member><LoadBalancerName>web</LoadBalancerName><LoadBalancerArn>${arn("web")}</LoadBalancerArn><Type>application</Type></member>
      <member><LoadBalancerName>plain</LoadBalancerName><LoadBalancerArn>${arn("plain")}</LoadBalancerArn><Type>network</Type></member>
      <member><LoadBalancerName>denied</LoadBalancerName><LoadBalancerArn>${arn("denied")}</LoadBalancerArn><Type>application</Type></member>
      <member><LoadBalancerName>gwlb</LoadBalancerName><LoadBalancerArn>${arn("gwlb")}</LoadBalancerArn><Type>gateway</Type></member>
    </LoadBalancers>
  </DescribeLoadBalancersResult>
</DescribeLoadBalancersResponse>`;
    const listener = (protocol: string, policy: string) =>
      `<member><Protocol>${protocol}</Protocol>${policy ? `<SslPolicy>${policy}</SslPolicy>` : ""}</member>`;
    const listeners = (members: string) => `<DescribeListenersResponse>
  <DescribeListenersResult><Listeners>${members}</Listeners></DescribeListenersResult>
</DescribeListenersResponse>`;
    const ctx = makeCtx({
      ec2Query: (_service, action, _version, params) => {
        if (action === "DescribeLoadBalancers") return parseXml(balancers);
        const target = params["LoadBalancerArn"];
        if (target === arn("web")) {
          return parseXml(
            listeners(
              listener("HTTPS", "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09") +
                listener("HTTP", "") +
                listener("HTTPS", "ELBSecurityPolicy-2016-08") +
                listener("HTTPS", "ELBSecurityPolicy-2016-08"),
            ),
          );
        }
        if (target === arn("denied")) {
          throw Object.assign(new Error("AccessDenied: not authorized"), { status: 403 });
        }
        return parseXml(listeners(listener("TCP", "")));
      },
    });
    const lbs = await listALBs(ctx, "acct");
    const byName = Object.fromEntries(lbs.map((lb) => [lb.externalId, lb.fields]));
    // Distinct, sorted, and only the listeners that terminate TLS.
    expect(byName["web"]!["sslPolicies"]).toBe(
      "ELBSecurityPolicy-2016-08, ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09",
    );
    // No TLS listener is a known answer; a refused read is not.
    expect(byName["plain"]!["sslPolicies"]).toBe("");
    expect(byName["denied"]).not.toHaveProperty("sslPolicies");
    expect(byName["gwlb"]).not.toHaveProperty("sslPolicies");
    // One call per balancer that can have listeners, none for the gateway one.
    const asked = vi
      .mocked(ctx.ec2Query)
      .mock.calls.filter((call) => call[1] === "DescribeListeners")
      .map((call) => (call[3] as Record<string, string>)["LoadBalancerArn"]);
    expect(asked.sort()).toEqual([arn("denied"), arn("plain"), arn("web")]);
  });

  it("listClassicELBs pages through Classic Load Balancers", async () => {
    const page = (name: string, next: string) => `<?xml version="1.0"?>
<DescribeLoadBalancersResponse>
  <DescribeLoadBalancersResult>
    <LoadBalancerDescriptions>
      <member>
        <LoadBalancerName>${name}</LoadBalancerName>
        <DNSName>${name}.elb.amazonaws.com</DNSName>
        <Scheme>internet-facing</Scheme>
        <VPCId>vpc-1</VPCId>
        <CreatedTime>2023-05-01T00:00:00Z</CreatedTime>
        <Instances><member><InstanceId>i-1</InstanceId></member></Instances>
        <ListenerDescriptions><member><Listener><Protocol>HTTP</Protocol><LoadBalancerPort>80</LoadBalancerPort><InstanceProtocol>HTTP</InstanceProtocol><InstancePort>8080</InstancePort></Listener></member></ListenerDescriptions>
        <AvailabilityZones><member>us-east-1a</member></AvailabilityZones>
      </member>
    </LoadBalancerDescriptions>
    ${next ? `<NextMarker>${next}</NextMarker>` : ""}
  </DescribeLoadBalancersResult>
</DescribeLoadBalancersResponse>`;
    let n = 0;
    const ctx = makeCtx({
      ec2Query: () => {
        n += 1;
        return parseXml(n === 1 ? page("one", "m2") : page("two", ""));
      },
    });
    const lbs = await listClassicELBs(ctx, "acct");
    expect(lbs.map((l) => l.externalId)).toEqual(["one", "two"]);
    const calls = vi.mocked(ctx.ec2Query).mock.calls;
    expect(calls[0]!.slice(0, 3)).toEqual([
      "elasticloadbalancing",
      "DescribeLoadBalancers",
      "2012-06-01",
    ]);
    expect(calls[1]![3]).toMatchObject({ Marker: "m2" });
    expect(lbs[0]!.fields).toMatchObject({
      instanceCount: 1,
      listeners: "HTTP:80 → HTTP:8080",
      availabilityZones: "us-east-1a",
      createdTime: "2023-05-01T00:00:00Z",
    });
  });

  it("listTargetGroups", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({ TargetGroups: { member: { TargetGroupName: "tg1", Port: 80 } } }),
    });
    expect((await listTargetGroups(ctx, "acct"))[0]!.fields.port).toBe(80);
  });
  it("listSecurityGroups counts rules", async () => {
    const ctx = makeCtx({
      ec2: () => ({
        securityGroupInfo: {
          item: {
            groupId: "sg-1",
            groupName: "g",
            ipPermissions: { item: [{}, {}] },
            ipPermissionsEgress: { item: {} },
          },
        },
      }),
    });
    const out = await listSecurityGroups(ctx, "acct");
    expect(out[0]!.fields.inboundRuleCount).toBe(2);
    expect(out[0]!.fields.outboundRuleCount).toBe(1);
  });
  it("listSubnets reads Name tag", async () => {
    const ctx = makeCtx({
      ec2: () => ({
        subnetSet: {
          item: {
            subnetId: "subnet-1",
            tagSet: { item: { key: "Name", value: "web" } },
            mapPublicIpOnLaunch: "true",
          },
        },
      }),
    });
    const out = await listSubnets(ctx, "acct");
    expect(out[0]!.displayName).toBe("web");
    expect(out[0]!.fields.mapPublicIp).toBe(true);
  });
  it("listRouteTables reads Name tag and main association", async () => {
    const ctx = makeCtx({
      ec2: () => ({
        routeTableSet: {
          item: {
            routeTableId: "rtb-1",
            vpcId: "vpc-1",
            tagSet: { item: { key: "Name", value: "main-rt" } },
            routeSet: { item: [{}, {}] },
            associationSet: { item: { main: "true" } },
          },
        },
      }),
    });
    const out = await listRouteTables(ctx, "acct");
    expect(out[0]!.displayName).toBe("main-rt");
    expect(out[0]!.fields.main).toBe(true);
    expect(out[0]!.fields.routeCount).toBe(2);
    expect(out[0]!.resolvedOutputs.routeTableId).toBe("rtb-1");
  });
  it("listNATGateways", async () => {
    const ctx = makeCtx({
      ec2: () => ({
        natGatewaySet: {
          item: {
            natGatewayId: "nat-1",
            natGatewayAddressSet: { item: { publicIp: "1.1.1.1", privateIp: "10.0.0.1" } },
          },
        },
      }),
    });
    expect((await listNATGateways(ctx, "acct"))[0]!.fields.publicIp).toBe("1.1.1.1");
  });
  it("listElasticIPs", async () => {
    const ctx = makeCtx({
      ec2: () => ({ addressesSet: { item: { allocationId: "eip-1", publicIp: "2.2.2.2" } } }),
    });
    expect((await listElasticIPs(ctx, "acct"))[0]!.displayName).toBe("2.2.2.2");
  });
  it("listInternetGateways", async () => {
    const ctx = makeCtx({
      ec2: () => ({
        internetGatewaySet: {
          item: {
            internetGatewayId: "igw-1",
            attachmentSet: { item: { vpcId: "vpc-1", state: "available" } },
          },
        },
      }),
    });
    expect((await listInternetGateways(ctx, "acct"))[0]!.fields.vpcId).toBe("vpc-1");
  });
});

describe("compute extended listers", () => {
  // Recorded shape: the DescribeAutoScalingGroups sample response from the
  // EC2 Auto Scaling API Reference, run through the real `parseXml`. The
  // groups sit under the Result element, which the lister used to skip.
  const asgPage = (
    name: string,
    launchTemplate: string,
    nextToken: string,
  ) => `<?xml version="1.0"?>
<DescribeAutoScalingGroupsResponse xmlns="https://autoscaling.amazonaws.com/doc/2011-01-01/">
  <DescribeAutoScalingGroupsResult>
    <AutoScalingGroups>
      <member>
        <AutoScalingGroupName>${name}</AutoScalingGroupName>
        <AutoScalingGroupARN>arn:aws:autoscaling:us-east-1:123456789012:autoScalingGroup:12345678-1234-1234-1234-123456789012:autoScalingGroupName/${name}</AutoScalingGroupARN>
        ${launchTemplate}
        <MixedInstancesPolicy />
        <MinSize>2</MinSize>
        <MaxSize>10</MaxSize>
        <DesiredCapacity>2</DesiredCapacity>
        <DefaultCooldown>300</DefaultCooldown>
        <AvailabilityZones>
          <member>us-east-1a</member>
          <member>us-east-1b</member>
        </AvailabilityZones>
        <LoadBalancerNames />
        <TargetGroupARNs />
        <HealthCheckType>ELB</HealthCheckType>
        <HealthCheckGracePeriod>300</HealthCheckGracePeriod>
        <Instances>
          <member>
            <ProtectedFromScaleIn>false</ProtectedFromScaleIn>
            <AvailabilityZone>us-east-1c</AvailabilityZone>
            <InstanceId>i-1234567890abcdef0</InstanceId>
            <InstanceType>t3.micro</InstanceType>
            <HealthStatus>Healthy</HealthStatus>
            <LifecycleState>InService</LifecycleState>
          </member>
        </Instances>
        <CreatedTime>2023-05-06T17:47:15.107Z</CreatedTime>
        <SuspendedProcesses />
        <VPCZoneIdentifier>subnet-057fa0918fEXAMPLE,subnet-610acd08EXAMPLE</VPCZoneIdentifier>
        <EnabledMetrics />
        <Status />
      </member>
    </AutoScalingGroups>
    ${nextToken ? `<NextToken>${nextToken}</NextToken>` : ""}
  </DescribeAutoScalingGroupsResult>
  <ResponseMetadata>
    <RequestId>7c6e177f-f082-11e1-ac58-3714bEXAMPLE</RequestId>
  </ResponseMetadata>
</DescribeAutoScalingGroupsResponse>`;

  it("listAutoScalingGroups reads groups under the Result element", async () => {
    const ctx = makeCtx({
      ec2Query: () =>
        parseXml(asgPage("my-asg", "<LaunchConfigurationName>my-lc</LaunchConfigurationName>", "")),
    });
    const out = await listAutoScalingGroups(ctx, "acct");
    expect(out).toHaveLength(1);
    expect(out[0]!.externalId).toBe("my-asg");
    expect(out[0]!.fields).toMatchObject({
      name: "my-asg",
      minSize: 2,
      maxSize: 10,
      desiredCapacity: 2,
      healthCheckType: "ELB",
      availabilityZones: "us-east-1a, us-east-1b",
      instanceCount: 1,
      launchTemplate: "",
      subnetIds: "subnet-057fa0918fEXAMPLE, subnet-610acd08EXAMPLE",
      targetGroupArns: "",
    });
    expect(out[0]!.resolvedOutputs.autoScalingGroupArn).toContain("autoScalingGroupName/my-asg");
    expect(out[0]!.createdAt).toBe("2023-05-06T17:47:15.107Z");
  });

  it("listAutoScalingGroups follows NextToken from the Result element", async () => {
    let n = 0;
    const ctx = makeCtx({
      ec2Query: () => {
        n += 1;
        return parseXml(
          n === 1
            ? asgPage(
                "web",
                "<LaunchTemplate><LaunchTemplateName>web-lt</LaunchTemplateName><Version>3</Version></LaunchTemplate>",
                "token-2",
              )
            : asgPage("batch", "<LaunchTemplate />", ""),
        );
      },
    });
    const out = await listAutoScalingGroups(ctx, "acct");
    expect(out.map((g) => g.externalId)).toEqual(["web", "batch"]);
    expect(out[0]!.fields.launchTemplate).toBe("web-lt@3");
    const calls = vi.mocked(ctx.ec2Query).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]!.slice(0, 3)).toEqual([
      "autoscaling",
      "DescribeAutoScalingGroups",
      "2011-01-01",
    ]);
    expect(calls[0]![3]).not.toHaveProperty("NextToken");
    expect(calls[1]![3]).toMatchObject({ NextToken: "token-2" });
  });
  it("listAppRunnerServices", async () => {
    const ctx = makeCtx({
      json: () => ({ ServiceSummaryList: [{ ServiceName: "svc", ServiceArn: "arn:svc" }] }),
    });
    expect((await listAppRunnerServices(ctx, "acct"))[0]!.resolvedOutputs.serviceArn).toBe(
      "arn:svc",
    );
  });
  it("listBatchJobQueues", async () => {
    const ctx = makeCtx({
      restJson: () => ({ jobQueues: [{ jobQueueName: "jq", jobQueueArn: "arn:jq" }] }),
    });
    expect((await listBatchJobQueues(ctx, "acct"))[0]!.displayName).toBe("jq");
  });
  it("listSageMakerEndpoints", async () => {
    const ctx = makeCtx({
      json: () => ({ Endpoints: [{ EndpointName: "ep", EndpointArn: "arn:ep" }] }),
    });
    expect((await listSageMakerEndpoints(ctx, "acct"))[0]!.fields.endpointName).toBe("ep");
  });
  it("listBedrockModels filters to TEXT + ON_DEMAND", async () => {
    fetchSigned.mockResolvedValue({
      json: async () => ({
        modelSummaries: [
          {
            modelId: "m1",
            modelName: "M1",
            outputModalities: ["TEXT"],
            inferenceTypesSupported: ["ON_DEMAND"],
          },
          { modelId: "m2", outputModalities: ["IMAGE"], inferenceTypesSupported: ["ON_DEMAND"] },
        ],
      }),
    });
    const out = await listBedrockModels(ctx_creds(), "acct");
    expect(out.length).toBe(1);
    expect(out[0]!.fields.modelId).toBe("m1");
  });
});

function ctx_creds(): ListerContext {
  return makeCtx({});
}

describe("messaging extended listers", () => {
  it("listKinesisStreams describes each stream", async () => {
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target.endsWith("ListStreams")) return { StreamNames: ["s1"] };
        if (target.endsWith("DescribeStream"))
          return {
            StreamDescription: { StreamStatus: "ACTIVE", Shards: [{}, {}], StreamARN: "arn:s" },
          };
        return {};
      },
    });
    const out = await listKinesisStreams(ctx, "acct");
    expect(out[0]!.fields.shardCount).toBe(2);
  });
  it("listKinesisStreams skips undescribable streams", async () => {
    const ctx = makeCtx({
      json: (_s, target, body) => {
        if (target.endsWith("ListStreams")) return { StreamNames: ["bad", "good"] };
        if (body["StreamName"] === "good") return { StreamDescription: {} };
        throw new Error("AccessDenied: denied");
      },
    });
    expect((await listKinesisStreams(ctx, "acct")).map((r) => r.externalId)).toEqual(["good"]);
  });
  it("listMSKClusters reads the camelCase wire shape", async () => {
    // The MSK REST API reference's ListClustersResponse is camelCase.
    const ctx = makeCtx({
      jsonGet: () => ({
        clusterInfoList: [
          {
            clusterName: "c",
            clusterArn: "arn:c",
            state: "ACTIVE",
            numberOfBrokerNodes: 3,
            currentBrokerSoftwareInfo: { kafkaVersion: "3.5" },
            brokerNodeGroupInfo: {
              instanceType: "kafka.m5.large",
              clientSubnets: ["subnet-1", "subnet-2"],
              securityGroups: ["sg-1"],
              storageInfo: { ebsStorageInfo: { volumeSize: 100 } },
            },
          },
        ],
      }),
    });
    const out = await listMSKClusters(ctx, "acct");
    expect(out[0]!.externalId).toBe("c");
    expect(out[0]!.fields).toMatchObject({
      state: "ACTIVE",
      numberOfBrokerNodes: 3,
      instanceType: "kafka.m5.large",
      storagePerBrokerGb: 100,
      kafkaVersion: "3.5",
      subnetIds: "subnet-1, subnet-2",
      securityGroupIds: "sg-1",
    });
    expect(out[0]!.resolvedOutputs.clusterArn).toBe("arn:c");
  });
  it("listMQBrokers reads the camelCase wire shape", async () => {
    // The Amazon MQ REST API reference's ListBrokersOutput is camelCase.
    const ctx = makeCtx({
      jsonGet: () => ({
        brokerSummaries: [
          {
            brokerName: "b",
            brokerId: "id",
            brokerArn: "arn:b",
            brokerState: "RUNNING",
            engineType: "ACTIVEMQ",
            deploymentMode: "SINGLE_INSTANCE",
            hostInstanceType: "mq.m5.large",
          },
        ],
      }),
    });
    const out = await listMQBrokers(ctx, "acct");
    expect(out[0]!.fields).toMatchObject({
      brokerName: "b",
      engineType: "ACTIVEMQ",
      status: "RUNNING",
      hostInstanceType: "mq.m5.large",
    });
    expect(out[0]!.resolvedOutputs.brokerArn).toBe("arn:b");
  });
  it("listEventBridgeRules", async () => {
    const ctx = makeCtx({
      json: () => ({ Rules: [{ Name: "r", Arn: "arn:r", State: "ENABLED" }] }),
    });
    expect((await listEventBridgeRules(ctx, "acct"))[0]!.fields.state).toBe("ENABLED");
  });
  it("listStepFunctions describes machines and falls back on error", async () => {
    let first = true;
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target.endsWith("ListStateMachines"))
          return {
            stateMachines: [
              { name: "sm1", stateMachineArn: "arn:1" },
              { name: "sm2", stateMachineArn: "arn:2" },
            ],
          };
        if (target.endsWith("DescribeStateMachine")) {
          if (first) {
            first = false;
            return { status: "ACTIVE", type: "STANDARD", creationDate: "2020" };
          }
          throw new Error("AccessDenied: denied");
        }
        return {};
      },
    });
    const out = await listStepFunctions(ctx, "acct");
    expect(out.length).toBe(2);
  });
});

describe("database extended listers", () => {
  // Recorded shape: the DescribeClusters sample response from the Amazon
  // Redshift API Reference. Clusters sit under the Result element and each
  // list item is a `<Cluster>`, not a `<member>`; the lister used to miss both.
  const redshiftPage = (id: string, marker: string) => `<?xml version="1.0"?>
<DescribeClustersResponse xmlns="http://redshift.amazonaws.com/doc/2012-12-01/">
  <DescribeClustersResult>
    <Clusters>
      <Cluster>
        <AllowVersionUpgrade>true</AllowVersionUpgrade>
        <ClusterIdentifier>${id}</ClusterIdentifier>
        <NumberOfNodes>1</NumberOfNodes>
        <AvailabilityZone>us-east-2f</AvailabilityZone>
        <ClusterVersion>1.0</ClusterVersion>
        <ClusterAvailabilityStatus>Available</ClusterAvailabilityStatus>
        <Endpoint>
          <Port>5439</Port>
          <Address>${id}.cmeaswqeuae.us-east-2.redshift.amazonaws.com</Address>
        </Endpoint>
        <VpcId>vpc-a1abc1a1</VpcId>
        <PubliclyAccessible>false</PubliclyAccessible>
        <ClusterCreateTime>2019-12-23T23:21:27.977Z</ClusterCreateTime>
        <MasterUsername>adminuser</MasterUsername>
        <DBName>dev</DBName>
        <IamRoles/>
        <ClusterSecurityGroups/>
        <NodeType>dc2.large</NodeType>
        <ClusterSubnetGroupName>default</ClusterSubnetGroupName>
        <Tags/>
        <VpcSecurityGroups>
          <VpcSecurityGroup>
            <VpcSecurityGroupId>sg-a1a123ab</VpcSecurityGroupId>
            <Status>active</Status>
          </VpcSecurityGroup>
        </VpcSecurityGroups>
        <Encrypted>false</Encrypted>
        <ClusterNodes>
          <member>
            <PrivateIPAddress>172.31.64.51</PrivateIPAddress>
            <NodeRole>SHARED</NodeRole>
            <PublicIPAddress>54.162.164.238</PublicIPAddress>
          </member>
        </ClusterNodes>
        <PendingModifiedValues/>
        <ClusterStatus>available</ClusterStatus>
      </Cluster>
    </Clusters>
    ${marker ? `<Marker>${marker}</Marker>` : ""}
  </DescribeClustersResult>
  <ResponseMetadata>
    <RequestId>e47f901c-283e-11ea-8397-219d1980588b</RequestId>
  </ResponseMetadata>
</DescribeClustersResponse>`;

  it("listRedshiftClusters reads <Cluster> items under the Result element", async () => {
    const ctx = makeCtx({ ec2Query: () => parseXml(redshiftPage("mycluster", "")) });
    const out = await listRedshiftClusters(ctx, "acct");
    expect(out).toHaveLength(1);
    expect(out[0]!.externalId).toBe("mycluster");
    expect(out[0]!.fields).toMatchObject({
      clusterIdentifier: "mycluster",
      nodeType: "dc2.large",
      status: "available",
      numberOfNodes: 1,
      dbName: "dev",
      availabilityZone: "us-east-2f",
      encrypted: false,
      publiclyAccessible: false,
      vpcId: "vpc-a1abc1a1",
      securityGroupIds: "sg-a1a123ab",
    });
    expect(out[0]!.resolvedOutputs).toMatchObject({
      endpoint: "mycluster.cmeaswqeuae.us-east-2.redshift.amazonaws.com",
      port: "5439",
      masterUsername: "adminuser",
      connectionString:
        "postgresql://adminuser@mycluster.cmeaswqeuae.us-east-2.redshift.amazonaws.com:5439/dev",
    });
    expect(out[0]!.createdAt).toBe("2019-12-23T23:21:27.977Z");
  });

  it("listRedshiftClusters follows Marker from the Result element", async () => {
    let n = 0;
    const ctx = makeCtx({
      ec2Query: () => {
        n += 1;
        return parseXml(n === 1 ? redshiftPage("first", "marker-2") : redshiftPage("second", ""));
      },
    });
    const out = await listRedshiftClusters(ctx, "acct");
    expect(out.map((c) => c.externalId)).toEqual(["first", "second"]);
    const calls = vi.mocked(ctx.ec2Query).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]!.slice(0, 3)).toEqual(["redshift", "DescribeClusters", "2012-12-01"]);
    expect(calls[0]![3]).not.toHaveProperty("Marker");
    expect(calls[1]![3]).toMatchObject({ Marker: "marker-2" });
  });
  it("listRDSClusters aurora-postgresql connection string", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({
        DescribeDBClustersResult: {
          DBClusters: {
            DBCluster: {
              DBClusterIdentifier: "c",
              Engine: "aurora-postgresql",
              MasterUsername: "u",
              Endpoint: "h",
              Port: 5432,
              DBClusterMembers: { DBClusterMember: [{}, {}] },
            },
          },
        },
      }),
    });
    const out = await listRDSClusters(ctx, "acct");
    expect(out[0]!.resolvedOutputs.connectionString).toBe("postgresql://u@h:5432");
    expect(out[0]!.fields.dbClusterMembers).toBe(2);
  });
  // Cluster describes carry the subnet group as a bare name string (instance
  // describes inline the whole group instead). Storing it is what lets the
  // `→ db-subnet-group` rule resolve.
  it.each([
    ["listRDSClusters", listRDSClusters, "aurora-postgresql"],
    ["listNeptuneClusters", listNeptuneClusters, "neptune"],
    ["listDocumentDBClusters", listDocumentDBClusters, "docdb"],
  ] as const)("%s stores the DB subnet group name", async (_name, lister, engine) => {
    const ctx = makeCtx({
      ec2Query: () => ({
        DescribeDBClustersResult: {
          DBClusters: {
            DBCluster: {
              DBClusterIdentifier: "c",
              Engine: engine,
              DBSubnetGroup: "prod-db-subnets",
            },
          },
        },
      }),
    });
    const out = await lister(ctx, "acct");
    expect(out[0]!.fields.dbSubnetGroupName).toBe("prod-db-subnets");
  });
  it("listDBSubnetGroups maps the DescribeDBSubnetGroups XML payload", async () => {
    // Verbatim shape from the RDS API reference sample response.
    const xml = `<DescribeDBSubnetGroupsResponse xmlns="http://rds.amazonaws.com/doc/2014-10-31/">
  <DescribeDBSubnetGroupsResult>
    <DBSubnetGroups>
      <DBSubnetGroup>
        <VpcId>vpc-e7abbdce</VpcId>
        <SubnetGroupStatus>Complete</SubnetGroupStatus>
        <DBSubnetGroupDescription>DB subnet group 1</DBSubnetGroupDescription>
        <DBSubnetGroupName>mydbsubnetgroup1</DBSubnetGroupName>
        <DBSubnetGroupArn>arn:aws:rds:us-west-2:123456789012:subgrp:mydbsubnetgroup1</DBSubnetGroupArn>
        <Subnets>
          <Subnet>
            <SubnetStatus>Active</SubnetStatus>
            <SubnetIdentifier>subnet-e8b3e5b1</SubnetIdentifier>
            <SubnetAvailabilityZone><Name>us-west-2a</Name></SubnetAvailabilityZone>
          </Subnet>
          <Subnet>
            <SubnetStatus>Active</SubnetStatus>
            <SubnetIdentifier>subnet-44b2f22e</SubnetIdentifier>
            <SubnetAvailabilityZone><Name>us-west-2b</Name></SubnetAvailabilityZone>
          </Subnet>
        </Subnets>
      </DBSubnetGroup>
      <DBSubnetGroup>
        <VpcId>vpc-c1e17bb8</VpcId>
        <SubnetGroupStatus>Complete</SubnetGroupStatus>
        <DBSubnetGroupDescription>My DB subnet group 2</DBSubnetGroupDescription>
        <DBSubnetGroupName>sub-grp-2</DBSubnetGroupName>
        <Subnets>
          <Subnet>
            <SubnetStatus>Active</SubnetStatus>
            <SubnetIdentifier>subnet-d281ef8a</SubnetIdentifier>
          </Subnet>
        </Subnets>
      </DBSubnetGroup>
    </DBSubnetGroups>
  </DescribeDBSubnetGroupsResult>
  <ResponseMetadata><RequestId>b783db3b</RequestId></ResponseMetadata>
</DescribeDBSubnetGroupsResponse>`;
    const ctx = makeCtx({ ec2Query: () => parseXml(xml) });
    const out = await listDBSubnetGroups(ctx, "acct");

    expect(out).toHaveLength(2);
    const first = out[0]!;
    // externalId is the group name, so the clusters' DBSubnetGroupName matches.
    expect(first.externalId).toBe("mydbsubnetgroup1");
    expect(first.id).toBe("acct:db-subnet-group:mydbsubnetgroup1");
    expect(first.displayName).toBe("mydbsubnetgroup1");
    expect(first.fields).toEqual({
      name: "mydbsubnetgroup1",
      region: "us-east-1",
      vpcId: "vpc-e7abbdce",
      subnetIds: "subnet-e8b3e5b1, subnet-44b2f22e",
      status: "Complete",
      description: "DB subnet group 1",
    });
    expect(first.resolvedOutputs.subnetGroupArn).toBe(
      "arn:aws:rds:us-west-2:123456789012:subgrp:mydbsubnetgroup1",
    );

    // A lone <Subnet> parses to a bare object rather than an array.
    expect(out[1]!.fields.subnetIds).toBe("subnet-d281ef8a");
    expect(out[1]!.resolvedOutputs.subnetGroupArn).toBe("");
  });
  it("listDBSubnetGroups returns nothing when the account has no groups", async () => {
    const ctx = makeCtx({ ec2Query: () => ({ DescribeDBSubnetGroupsResult: {} }) });
    expect(await listDBSubnetGroups(ctx, "acct")).toEqual([]);
  });
  it("listOpenSearchDomains describes each domain", async () => {
    const ctx = makeCtx({
      jsonGet: (_s, path) => {
        if (path === "/2021-01-01/domain") return { DomainNames: [{ DomainName: "d1" }] };
        return {
          DomainStatus: {
            EngineVersion: "OpenSearch_2.5",
            ClusterConfig: { InstanceType: "t3", InstanceCount: 2 },
            Endpoint: "ep",
          },
        };
      },
    });
    const out = await listOpenSearchDomains(ctx, "acct");
    expect(out[0]!.resolvedOutputs.dashboardEndpoint).toBe("ep/_dashboards");
  });
  it("listOpenSearchDomains skips undescribable", async () => {
    const ctx = makeCtx({
      jsonGet: (_s, path) => {
        if (path === "/2021-01-01/domain")
          return { DomainNames: [{ DomainName: "d1" }, { DomainName: "d2" }] };
        if (path?.endsWith("/d2")) return { DomainStatus: {} };
        throw new Error("AccessDenied: denied");
      },
    });
    expect((await listOpenSearchDomains(ctx, "acct")).map((r) => r.externalId)).toEqual(["d2"]);
  });
  it("listNeptuneClusters filters by engine", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({
        DescribeDBClustersResult: {
          DBClusters: {
            DBCluster: [
              { DBClusterIdentifier: "n", Engine: "neptune" },
              { DBClusterIdentifier: "x", Engine: "mysql" },
            ],
          },
        },
      }),
    });
    const out = await listNeptuneClusters(ctx, "acct");
    expect(out.length).toBe(1);
    expect(out[0]!.fields.clusterIdentifier).toBe("n");
  });
  it("listDocumentDBClusters filters by engine + builds mongo connection string", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({
        DescribeDBClustersResult: {
          DBClusters: {
            DBCluster: {
              DBClusterIdentifier: "doc",
              Engine: "docdb",
              MasterUsername: "u",
              Endpoint: "h",
              Port: 27017,
            },
          },
        },
      }),
    });
    const out = await listDocumentDBClusters(ctx, "acct");
    expect(out[0]!.resolvedOutputs.connectionString).toBe("mongodb://u@h:27017/");
  });
  it("listEFSFileSystems reads Name tag + size", async () => {
    const ctx = makeCtx({
      jsonGet: () => ({
        FileSystems: [
          {
            FileSystemId: "fs-1",
            Tags: [{ Key: "Name", Value: "data" }],
            SizeInBytes: { Value: 1000 },
            Encrypted: true,
          },
        ],
      }),
    });
    const out = await listEFSFileSystems(ctx, "acct");
    expect(out[0]!.displayName).toBe("data");
    expect(out[0]!.fields.sizeInBytes).toBe(1000);
  });
});

describe("observability extended listers", () => {
  it("listCloudWatchAlarms", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({
        DescribeAlarmsResult: {
          MetricAlarms: {
            member: { AlarmName: "a", StateValue: "OK", Threshold: 80, ActionsEnabled: true },
          },
        },
      }),
    });
    const out = await listCloudWatchAlarms(ctx, "acct");
    expect(out[0]!.fields.actionsEnabled).toBe(true);
  });
  it("listCloudWatchLogGroups converts creation time", async () => {
    const ctx = makeCtx({
      json: () => ({
        logGroups: [{ logGroupName: "/lg", storedBytes: 100, creationTime: 1577836800000 }],
      }),
    });
    const out = await listCloudWatchLogGroups(ctx, "acct");
    expect(out[0]!.createdAt).toContain("2020-01-01");
  });
  it("listCloudTrailTrails", async () => {
    const ctx = makeCtx({
      json: () => ({
        trailList: [{ Name: "t", S3BucketName: "bucket", IsMultiRegionTrail: true }],
      }),
    });
    expect((await listCloudTrailTrails(ctx, "acct"))[0]!.fields.isMultiRegion).toBe(true);
  });
  it("listBackupVaults", async () => {
    const ctx = makeCtx({
      restJson: () => ({ BackupVaultList: [{ BackupVaultName: "v", NumberOfRecoveryPoints: 3 }] }),
    });
    expect((await listBackupVaults(ctx, "acct"))[0]!.fields.numberOfRecoveryPoints).toBe(3);
  });
});

describe("security extended listers", () => {
  it("listIAMRoles", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({ ListRolesResult: { Roles: { member: { RoleName: "r", Arn: "arn:r" } } } }),
    });
    expect((await listIAMRoles(ctx, "acct"))[0]!.resolvedOutputs.roleArn).toBe("arn:r");
  });
  it("listACMCertificates describes certs and falls back", async () => {
    let first = true;
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target.endsWith("ListCertificates"))
          return {
            CertificateSummaryList: [
              { CertificateArn: "arn:1", DomainName: "a.com" },
              { CertificateArn: "arn:2", DomainName: "b.com" },
            ],
          };
        if (target.endsWith("DescribeCertificate")) {
          if (first) {
            first = false;
            return {
              Certificate: {
                DomainName: "a.com",
                Status: "ISSUED",
                SubjectAlternativeNames: ["x"],
                InUseBy: ["y"],
              },
            };
          }
          throw new Error("AccessDenied: denied");
        }
        return {};
      },
    });
    const out = await listACMCertificates(ctx, "acct");
    expect(out.length).toBe(2);
    expect(out[0]!.fields.inUseBy).toBe(1);
  });
  it("listWAFWebACLs describes acls and falls back", async () => {
    let first = true;
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target.endsWith("ListWebACLs"))
          return {
            WebACLs: [
              { Name: "a", Id: "id1", ARN: "arn:1" },
              { Name: "b", Id: "id2", ARN: "arn:2" },
            ],
          };
        if (target.endsWith("GetWebACL")) {
          if (first) {
            first = false;
            return {
              WebACL: { Description: "d", Rules: [{}], DefaultAction: { Allow: {} }, Capacity: 10 },
            };
          }
          throw new Error("AccessDenied: denied");
        }
        return {};
      },
    });
    const out = await listWAFWebACLs(ctx, "acct");
    expect(out.length).toBe(2);
    expect(out[0]!.fields.defaultAction).toBe("ALLOW");
  });
  it("listSSMParameters", async () => {
    const ctx = makeCtx({
      json: () => ({ Parameters: [{ Name: "/p", Type: "String", Version: 1 }] }),
    });
    const out = await listSSMParameters(ctx, "acct");
    expect(out[0]!.resolvedOutputs.parameterArn).toContain(":parameter/p");
  });
  it("listCognitoUserPools describes pools and falls back", async () => {
    let first = true;
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target.endsWith("ListUserPools"))
          return {
            UserPools: [
              { Id: "p1", Name: "n1" },
              { Id: "p2", Name: "n2" },
            ],
          };
        if (target.endsWith("DescribeUserPool")) {
          if (first) {
            first = false;
            return {
              UserPool: { MfaConfiguration: "ON", EstimatedNumberOfUsers: 5, Arn: "arn:p" },
            };
          }
          throw new Error("AccessDenied: denied");
        }
        return {};
      },
    });
    const out = await listCognitoUserPools(ctx, "acct");
    expect(out.length).toBe(2);
    expect(out[0]!.fields.mfaConfiguration).toBe("ON");
  });
});

describe("devtools extended listers", () => {
  it("listCodeBuildProjects returns [] when none", async () => {
    const ctx = makeCtx({ json: () => ({ projects: [] }) });
    expect(await listCodeBuildProjects(ctx, "acct")).toEqual([]);
  });
  it("listCodeBuildProjects batch-gets projects", async () => {
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target.endsWith("ListProjects")) return { projects: ["p1"] };
        if (target.endsWith("BatchGetProjects"))
          return {
            projects: [
              {
                name: "p1",
                source: { type: "GITHUB" },
                environment: { image: "img", computeType: "SMALL" },
                badge: { badgeEnabled: true },
                arn: "arn:p",
              },
            ],
          };
        return {};
      },
    });
    const out = await listCodeBuildProjects(ctx, "acct");
    expect(out[0]!.fields.sourceType).toBe("GITHUB");
    expect(out[0]!.fields.badge).toBe(true);
  });
  it("listCodePipelines", async () => {
    const ctx = makeCtx({
      json: () => ({ pipelines: [{ name: "pp", version: 2, pipelineType: "V2" }] }),
    });
    const out = await listCodePipelines(ctx, "acct");
    expect(out[0]!.resolvedOutputs.pipelineArn).toContain(":pp");
  });
  it("listCloudFormationStacks", async () => {
    const ctx = makeCtx({
      ec2Query: () => ({
        DescribeStacksResult: {
          Stacks: {
            member: {
              StackName: "s",
              StackId: "arn:s",
              StackStatus: "CREATE_COMPLETE",
              DriftInformation: { StackDriftStatus: "IN_SYNC" },
            },
          },
        },
      }),
    });
    expect((await listCloudFormationStacks(ctx, "acct"))[0]!.fields.driftStatus).toBe("IN_SYNC");
  });
  it("listGlueDatabases", async () => {
    const ctx = makeCtx({
      json: () => ({ DatabaseList: [{ Name: "db", LocationUri: "s3://x" }] }),
    });
    expect((await listGlueDatabases(ctx, "acct"))[0]!.fields.locationUri).toBe("s3://x");
  });
  it("listAPIGateways reads the camelCase wire shape", async () => {
    // The API Gateway v2 REST reference's `Apis` body is camelCase.
    const ctx = makeCtx({
      jsonGet: () => ({
        items: [
          {
            name: "api",
            apiId: "a1",
            protocolType: "HTTP",
            routeSelectionExpression: "$request.method $request.path",
            apiEndpoint: "https://a1.execute-api.us-east-1.amazonaws.com",
          },
        ],
      }),
    });
    const out = await listAPIGateways(ctx, "acct");
    expect(out[0]!.externalId).toBe("a1");
    expect(out[0]!.fields).toMatchObject({ name: "api", protocolType: "HTTP", routeCount: 1 });
    expect(out[0]!.resolvedOutputs.apiEndpoint).toBe(
      "https://a1.execute-api.us-east-1.amazonaws.com",
    );
  });
});
