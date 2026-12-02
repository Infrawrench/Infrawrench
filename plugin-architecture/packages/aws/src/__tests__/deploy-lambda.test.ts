import { DEPLOY_RELEASE_TAG, DEPLOY_TAG, base64ToBytes } from "@infrawrench/plugin-base";
import type { DeploySpec, DeployedVersion } from "@infrawrench/plugin-base";
import { describe, expect, it } from "vitest";

import { AwsRequestError } from "../aws-errors.js";
import {
  appendZipFile,
  gzip,
  readTar,
  readZipEntries,
  readZipEntry,
  sha256Hex,
  writeTar,
} from "../deploy-archive.js";
import {
  AWS_DEPLOY_TARGET,
  EXEC_ROLE,
  type AwsDeployCalls,
  ecrRepositoryName,
  functionVariables,
  lambdaDeployVersion,
  lambdaFunctionName,
  lambdaInvokeDetails,
  lambdaListTagged,
  lambdaPreflight,
  lambdaPromote,
  lambdaPrune,
  lambdaRouterCredentials,
  lambdaRuntime,
  lambdaTeardown,
  routerRoleName,
  snapStartFor,
  webAdapterLayerArn,
} from "../deploy-lambda.js";

const text = (s: string) => new TextEncoder().encode(s);
const EMPTY_ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);
const notFound = (code = "ResourceNotFoundException") =>
  new AwsRequestError(`${code}: not found`, 404, code);
const ACCOUNT = "123456789012";
const USER = `arn:aws:iam::${ACCOUNT}:user/deployer`;
const ARTIFACT_URL = "https://artifacts.example.test/build.bin";
const LAYER_URL = "https://prod-layers.s3.us-east-1.amazonaws.com/adapter.zip";

interface Fn {
  name: string;
  region: string;
  arn: string;
  packageType: "Zip" | "Image";
  tags: Record<string, string>;
  config: Record<string, unknown>;
  versions: { Version: string; Description: string; LastModified: string }[];
  alias?: { FunctionVersion: string };
}

interface Role {
  arn: string;
  trust: string;
  inline: Map<string, string>;
  attached: Set<string>;
}

/**
 * A fake AWS account: Lambda functions with versions and an alias, IAM roles,
 * ECR repositories and STS, in memory. Records every write. No network.
 */
function fakeAccount(
  options: {
    artifact?: Uint8Array;
    layerZip?: Uint8Array;
    callerArn?: string;
    simulate?: AwsDeployCalls["simulate"];
    regions?: string[];
    health?: number;
  } = {},
) {
  const functions = new Map<string, Fn>();
  const roles = new Map<string, Role & { tags: Record<string, string> }>();
  const repos = new Map<string, { tags: Record<string, string>; images: Map<string, string> }>();
  const blobs = new Map<string, Uint8Array>();
  const uploads = new Map<string, Uint8Array[]>();
  const writes: string[] = [];
  const assumed: Record<string, string>[] = [];
  const key = (region: string, name: string) => `${region}/${name}`;

  const lambda = async <T>(region: string, method: string, path: string, body?: object) => {
    const b = (body ?? {}) as Record<string, any>;
    const url = new URL(`https://lambda${path}`);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (method !== "GET") writes.push(`lambda ${method} ${url.pathname}${url.search}`);
    if (parts[0] === "2018-10-31") return { Content: { Location: LAYER_URL } } as T;
    if (parts[0] === "2017-03-31") {
      const fn = [...functions.values()].find((f) => f.arn === parts[2]);
      if (!fn) throw notFound();
      if (method === "POST") Object.assign(fn.tags, b["Tags"]);
      return { Tags: fn.tags } as T;
    }
    const name = parts[2];
    if (!name) {
      if (method === "POST") {
        const fn: Fn = {
          name: b["FunctionName"],
          region,
          arn: `arn:aws:lambda:${region}:${ACCOUNT}:function:${b["FunctionName"]}`,
          packageType: b["PackageType"],
          tags: { ...b["Tags"] },
          config: { ...b },
          versions: [],
        };
        functions.set(key(region, fn.name), fn);
        return { FunctionArn: fn.arn, CodeSha256: "sha-1" } as T;
      }
      return {
        Functions: [...functions.values()]
          .filter((f) => f.region === region)
          .map((f) => ({ FunctionName: f.name, FunctionArn: f.arn, PackageType: f.packageType })),
      } as T;
    }
    const fn = functions.get(key(region, name));
    const sub = parts[3];
    if (!fn) throw notFound();
    const qualifier = url.searchParams.get("Qualifier");
    if (!sub && method === "GET") {
      return {
        Configuration: { FunctionArn: fn.arn, PackageType: fn.packageType },
        Tags: fn.tags,
      } as T;
    }
    if (!sub && method === "DELETE") {
      if (qualifier) {
        const before = fn.versions.length;
        fn.versions = fn.versions.filter((v) => v.Version !== qualifier);
        if (fn.versions.length === before) throw notFound();
      } else functions.delete(key(region, name));
      return null as T;
    }
    if (sub === "configuration") {
      if (method === "PUT") Object.assign(fn.config, b);
      return { State: "Active", LastUpdateStatus: "Successful" } as T;
    }
    if (sub === "code") return { CodeSha256: "sha-2" } as T;
    if (sub === "versions" && method === "GET") {
      return {
        Versions: [{ Version: "$LATEST", Description: "" }, ...fn.versions].map((v) => ({
          ...v,
          FunctionArn: `${fn.arn}:${v.Version}`,
        })),
      } as T;
    }
    if (sub === "versions" && method === "POST") {
      const Version = String(fn.versions.length + 1);
      fn.versions.push({
        Version,
        Description: b["Description"],
        LastModified: "2026-12-02T00:00:00Z",
      });
      return { Version, FunctionArn: `${fn.arn}:${Version}` } as T;
    }
    if (sub === "invocations") return { statusCode: options.health ?? 200, body: "ok" } as T;
    if (sub === "aliases") {
      if (method === "GET") {
        if (!fn.alias) throw notFound();
        return fn.alias as T;
      }
      if (method === "PUT" && !fn.alias) throw notFound();
      fn.alias = { FunctionVersion: b["FunctionVersion"] };
      return fn.alias as T;
    }
    throw new Error(`unexpected lambda ${method} ${path}`);
  };

  const ecr = async <T>(_region: string, action: string, body: object) => {
    const b = body as Record<string, any>;
    if (
      !["BatchCheckLayerAvailability", "DescribeRepositories", "ListTagsForResource"].includes(
        action,
      )
    ) {
      writes.push(`ecr ${action}`);
    }
    const repo = repos.get(b["repositoryName"] ?? b["repositoryNames"]?.[0] ?? "");
    switch (action) {
      case "CreateRepository":
        if (repo) throw new AwsRequestError("exists", 400, "RepositoryAlreadyExistsException");
        repos.set(b["repositoryName"], {
          tags: Object.fromEntries(b["tags"].map((t: any) => [t.Key, t.Value])),
          images: new Map(),
        });
        return {} as T;
      case "BatchCheckLayerAvailability":
        return {
          layers: b["layerDigests"].map((d: string) => ({
            layerDigest: d,
            layerAvailability: blobs.has(d) ? "AVAILABLE" : "UNAVAILABLE",
          })),
        } as T;
      case "InitiateLayerUpload": {
        const uploadId = `00000000-0000-0000-0000-${String(uploads.size).padStart(12, "0")}`;
        uploads.set(uploadId, []);
        return { uploadId, partSize: 4 } as T;
      }
      case "UploadLayerPart":
        uploads.get(b["uploadId"])!.push(base64ToBytes(b["layerPartBlob"]));
        return {} as T;
      case "CompleteLayerUpload": {
        const parts = uploads.get(b["uploadId"])!;
        const whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) {
          whole.set(p, at);
          at += p.length;
        }
        const digest = `sha256:${await sha256Hex(whole)}`;
        if (digest !== b["layerDigests"][0]) throw new Error("digest mismatch");
        blobs.set(digest, whole);
        return {} as T;
      }
      case "PutImage":
        repo!.images.set(b["imageTag"], b["imageManifest"]);
        return {} as T;
      case "BatchDeleteImage":
        if (!repo) throw notFound("RepositoryNotFoundException");
        repo.images.delete(b["imageIds"][0].imageTag);
        return {} as T;
      case "DescribeRepositories":
        if (!repo) throw notFound("RepositoryNotFoundException");
        return {
          repositories: [
            {
              repositoryArn: `arn:aws:ecr:eu-west-2:${ACCOUNT}:repository/${b["repositoryNames"][0]}`,
            },
          ],
        } as T;
      case "ListTagsForResource": {
        const name = String(b["resourceArn"]).split("repository/")[1]!;
        return {
          tags: Object.entries(repos.get(name)?.tags ?? {}).map(([Key, Value]) => ({ Key, Value })),
        } as T;
      }
      case "DeleteRepository":
        repos.delete(b["repositoryName"]);
        return {} as T;
    }
    throw new Error(`unexpected ecr ${action}`);
  };

  const iam = async <T>(action: string, p: Record<string, string> = {}) => {
    if (!action.startsWith("Get") && !action.startsWith("List")) writes.push(`iam ${action}`);
    const role = roles.get(p["RoleName"] ?? "");
    switch (action) {
      case "GetRole":
        if (!role) throw new AwsRequestError("NoSuchEntity", 404, "NoSuchEntity");
        return {
          GetRoleResult: {
            Role: {
              Arn: role.arn,
              Tags: { member: Object.entries(role.tags).map(([Key, Value]) => ({ Key, Value })) },
            },
          },
        } as T;
      case "CreateRole": {
        const arn = `arn:aws:iam::${ACCOUNT}:role/${p["RoleName"]}`;
        roles.set(p["RoleName"]!, {
          arn,
          trust: p["AssumeRolePolicyDocument"]!,
          inline: new Map(),
          attached: new Set(),
          tags: { [p["Tags.member.1.Key"]!]: p["Tags.member.1.Value"]! },
        });
        return { CreateRoleResult: { Role: { Arn: arn } } } as T;
      }
      case "AttachRolePolicy":
        role!.attached.add(p["PolicyArn"]!);
        return {} as T;
      case "PutRolePolicy":
        role!.inline.set(p["PolicyName"]!, p["PolicyDocument"]!);
        return {} as T;
      case "ListRolePolicies":
        return {
          ListRolePoliciesResult: { PolicyNames: { member: [...role!.inline.keys()] } },
        } as T;
      case "ListAttachedRolePolicies":
        return {
          ListAttachedRolePoliciesResult: {
            AttachedPolicies: { member: [...role!.attached].map((PolicyArn) => ({ PolicyArn })) },
          },
        } as T;
      case "DeleteRolePolicy":
        role!.inline.delete(p["PolicyName"]!);
        return {} as T;
      case "DetachRolePolicy":
        role!.attached.delete(p["PolicyArn"]!);
        return {} as T;
      case "DeleteRole":
        roles.delete(p["RoleName"]!);
        return {} as T;
    }
    throw new Error(`unexpected iam ${action}`);
  };

  const calls: AwsDeployCalls = {
    homeRegion: "us-east-1",
    lambda,
    ecr,
    iam,
    sts: async <T>(action: string, p: Record<string, string>) => {
      expect(action).toBe("AssumeRole");
      assumed.push(p);
      return {
        AssumeRoleResult: {
          Credentials: {
            AccessKeyId: "ASIAROUTER",
            SecretAccessKey: "router-secret",
            SessionToken: "router-token",
            Expiration: "2026-12-02T01:00:00Z",
          },
        },
      } as T;
    },
    ec2: async <T>() =>
      ({
        regionInfo: {
          item: (options.regions ?? ["us-east-1", "eu-west-2"]).map((regionName) => ({
            regionName,
          })),
        },
      }) as T,
    identity: async () => ({ arn: options.callerArn ?? USER, account: ACCOUNT }),
    simulate:
      options.simulate ?? (async (actions) => new Map(actions.map((a) => [a, true] as const))),
    download: async (url) => {
      if (url === ARTIFACT_URL && options.artifact) return options.artifact;
      if (url === LAYER_URL && options.layerZip) return options.layerZip;
      throw new Error(`unexpected download ${url}`);
    },
    sleep: async () => {},
  };
  return { calls, functions, roles, repos, blobs, writes, assumed };
}

async function zipArtifact(files: Record<string, string> = { "server.js": "listen()" }) {
  let zip: Uint8Array = EMPTY_ZIP;
  for (const [name, body] of Object.entries(files))
    zip = appendZipFile(zip, name, text(body), 0o644);
  return { bytes: zip, sha256: await sha256Hex(zip) };
}

const TAGS = {
  [DEPLOY_TAG]: "org_1",
  "infrawrench-hosting-project": "proj_1",
  "infrawrench-hosting-environment": "env_1",
  [DEPLOY_RELEASE_TAG]: "rel_1",
};

function spec(
  artifact: { bytes: Uint8Array; sha256: string },
  over: Partial<DeploySpec> = {},
): DeploySpec {
  return {
    target: "lambda",
    region: "eu-west-2",
    name: "iw-shop-main-web",
    releaseId: "rel_1",
    artifact: {
      kind: "zip",
      url: ARTIFACT_URL,
      sha256: artifact.sha256,
      sizeBytes: artifact.bytes.length,
    },
    port: 3000,
    start: "node server.js",
    healthCheckPath: "/healthz",
    memoryMb: 1024,
    timeoutSeconds: 30,
    env: { DATABASE_URL: "postgres://db" },
    tags: TAGS,
    ...over,
  };
}

describe("the declaration", () => {
  it("declares Lambda with verified limits", () => {
    const [lambda] = AWS_DEPLOY_TARGET.targets;
    expect(lambda.id).toBe("lambda");
    expect(lambda.invoke).toBe("aws-lambda");
    expect(lambda.limits.maxDurationSeconds).toBe(1800);
    expect(lambda.memoryOptionsMb[0]).toBe(128);
    expect(lambda.memoryOptionsMb.at(-1)).toBe(10240);
  });

  it("names the adapter layer per architecture", () => {
    expect(webAdapterLayerArn("eu-west-2", "x86_64")).toBe(
      "arn:aws:lambda:eu-west-2:753240598075:layer:LambdaAdapterLayerX86:30",
    );
    expect(webAdapterLayerArn("eu-west-2", "arm64")).toContain("LambdaAdapterLayerArm64:30");
  });
});

describe("names", () => {
  it("keeps a fitting deploy name and shortens a long one deterministically", async () => {
    expect(await lambdaFunctionName("iw-shop-main-web")).toBe("iw-shop-main-web");
    const long = `iw-${"a".repeat(80)}`;
    const short = await lambdaFunctionName(long);
    expect(short.length).toBeLessThanOrEqual(64);
    expect(short).toBe(await lambdaFunctionName(long));
    expect(short).not.toBe(await lambdaFunctionName(`${long}b`));
    expect(ecrRepositoryName("iw-Shop_Main")).toBe("iw-shop-main");
  });

  it("gives each connection principal its own router role", async () => {
    const a = await routerRoleName(USER);
    expect(a).toMatch(/^iw-hosting-router-[0-9a-f]{12}$/);
    expect(a).not.toBe(await routerRoleName(`arn:aws:iam::${ACCOUNT}:user/other`));
  });
});

describe("runtimes and variables", () => {
  it("picks the runtime the start command needs", () => {
    expect(lambdaRuntime("node server.js")).toBe("nodejs24.x");
    expect(lambdaRuntime("#!/bin/sh\nexec uvicorn app:app --port 8080")).toBe("python3.14");
    expect(lambdaRuntime("java -jar app.jar")).toBe("java25");
    expect(lambdaRuntime("./server")).toBe("provided.al2023");
  });

  it("turns SnapStart on only where Lambda snapshots the runtime itself", () => {
    expect(snapStartFor("python3.14", "eu-west-2")).toBe(true);
    expect(snapStartFor("java25", "us-east-1")).toBe(true);
    expect(snapStartFor("dotnet10", "us-east-1")).toBe(true);
    expect(snapStartFor("nodejs24.x", "us-east-1")).toBe(false);
    expect(snapStartFor("provided.al2023", "us-east-1")).toBe(false);
    expect(snapStartFor(null, "us-east-1")).toBe(false);
    expect(snapStartFor("python3.14", "ap-southeast-6")).toBe(false);
  });

  it("adds the adapter's settings and refuses Lambda's reserved names and oversized sets", async () => {
    const artifact = await zipArtifact();
    expect(functionVariables(spec(artifact))).toMatchObject({
      PORT: "3000",
      DATABASE_URL: "postgres://db",
      AWS_LWA_PORT: "3000",
      AWS_LWA_READINESS_CHECK_PATH: "/healthz",
      AWS_LWA_INVOKE_MODE: "buffered",
      AWS_LAMBDA_EXEC_WRAPPER: "/opt/bootstrap",
    });
    expect(() => functionVariables(spec(artifact, { env: { AWS_REGION: "x" } }))).toThrow(
      "Lambda sets AWS_REGION itself",
    );
    expect(() => functionVariables(spec(artifact, { env: { BIG: "x".repeat(5000) } }))).toThrow(
      "at most 4 KB",
    );
  });
});

describe("lambdaPreflight", () => {
  it("passes with every permission, and lists the enabled regions", async () => {
    const { calls, writes } = fakeAccount();
    const result = await lambdaPreflight(calls, "lambda", "eu-west-2");
    expect(result).toEqual({
      ok: true,
      missing: [],
      problems: [],
      enabledRegions: ["us-east-1", "eu-west-2"],
    });
    expect(writes).toEqual([]);
  });

  it("names what the policy lacks, scoped to hosting-named resources", async () => {
    const resources: string[] = [];
    const { calls } = fakeAccount({
      simulate: async (actions, resource) => {
        resources.push(resource?.(ACCOUNT) ?? "*");
        return new Map(
          actions.map((a) => [a, a !== "lambda:PublishVersion" && a !== "iam:PassRole"] as const),
        );
      },
    });
    const result = await lambdaPreflight(calls, "lambda", "eu-west-2");
    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.permission)).toEqual([
      "lambda:PublishVersion",
      "iam:PassRole",
    ]);
    expect(resources).toEqual([
      `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:iw-hosting-preflight`,
      `arn:aws:iam::${ACCOUNT}:role/iw-hosting-preflight`,
      `arn:aws:ecr:eu-west-2:${ACCOUNT}:repository/iw-hosting-preflight`,
    ]);
  });

  it("names the simulator when it may not run it", async () => {
    const { calls } = fakeAccount({ simulate: async () => null });
    const result = await lambdaPreflight(calls, "lambda", "eu-west-2");
    expect(result.missing.map((m) => m.permission)).toEqual(["iam:SimulatePrincipalPolicy"]);
  });

  it("refuses a region the account has not enabled, the root user and an unknown target", async () => {
    const { calls } = fakeAccount({
      regions: ["us-east-1"],
      callerArn: `arn:aws:iam::${ACCOUNT}:root`,
    });
    const result = await lambdaPreflight(calls, "lambda", "eu-west-2");
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      "The region eu-west-2 is not enabled on this AWS account",
      expect.stringContaining("root user"),
    ]);
    expect((await lambdaPreflight(calls, "fargate")).problems).toEqual([
      'AWS has no deploy target "fargate"',
    ]);
  });

  it("says when AWS does not publish the adapter in the region", async () => {
    const fake = fakeAccount();
    const lambda = fake.calls.lambda;
    fake.calls.lambda = async (region, method, path, body) => {
      if (path.startsWith("/2018-10-31/layers")) throw notFound();
      return lambda(region, method, path, body);
    };
    const result = await lambdaPreflight(fake.calls, "lambda", "eu-west-2");
    expect(result.problems).toEqual([
      "AWS's Lambda Web Adapter is not published in eu-west-2; choose another region",
    ]);
  });
});

describe("lambdaDeployVersion (zip)", () => {
  it("creates the role and function, publishes a version named by the release, and checks health", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes });
    const version = await lambdaDeployVersion(fake.calls, spec(artifact));

    expect(version).toEqual({
      id: `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:iw-shop-main-web`,
      version: "1",
      region: "eu-west-2",
      label: "lambda iw-shop-main-web:1",
      data: { functionName: "iw-shop-main-web", packageType: "Zip", releaseId: "rel_1" },
    });
    const fn = fake.functions.get("eu-west-2/iw-shop-main-web")!;
    expect(fn.tags).toEqual(TAGS);
    expect(fn.config).toMatchObject({
      PackageType: "Zip",
      Runtime: "nodejs24.x",
      Handler: "iw-run.sh",
      Layers: ["arn:aws:lambda:eu-west-2:753240598075:layer:LambdaAdapterLayerX86:30"],
      MemorySize: 1024,
      Timeout: 30,
      Role: `arn:aws:iam::${ACCOUNT}:role/${EXEC_ROLE}`,
      SnapStart: { ApplyOn: "None" },
      Publish: false,
    });
    // The zip Lambda got has the start script beside the build's files.
    const zip = base64ToBytes((fn.config["Code"] as { ZipFile: string }).ZipFile);
    const run = readZipEntries(zip).find((e) => e.name === "iw-run.sh")!;
    expect(new TextDecoder().decode(await readZipEntry(zip, run))).toBe(
      "#!/bin/sh\nexec node server.js\n",
    );
    expect(fn.versions[0]!.Description).toBe("Infrawrench Hosting release:rel_1");
    expect(fake.roles.get(EXEC_ROLE)!.attached).toEqual(
      new Set(["arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]),
    );
    expect(fake.writes).toContain(
      "lambda POST /2015-03-31/functions/iw-shop-main-web/invocations?Qualifier=1",
    );
  });

  it("publishes nothing new when the same release is deployed again", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes });
    const first = await lambdaDeployVersion(fake.calls, spec(artifact));
    fake.writes.length = 0;
    const again = await lambdaDeployVersion(fake.calls, spec(artifact));
    expect(again).toEqual(first);
    expect(fake.writes).toEqual([]);
    expect(fake.functions.get("eu-west-2/iw-shop-main-web")!.versions).toHaveLength(1);
  });

  it("updates code and configuration for a new release and publishes the next version", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes });
    await lambdaDeployVersion(fake.calls, spec(artifact));
    fake.writes.length = 0;
    const second = await lambdaDeployVersion(
      fake.calls,
      spec(artifact, { releaseId: "rel_2", start: "python3 -m uvicorn app:app", memoryMb: 2048 }),
    );
    expect(second.version).toBe("2");
    expect(fake.writes).toEqual([
      "lambda PUT /2015-03-31/functions/iw-shop-main-web/code",
      "lambda PUT /2015-03-31/functions/iw-shop-main-web/configuration",
      `lambda POST /2017-03-31/tags/${encodeURIComponent(`arn:aws:lambda:eu-west-2:${ACCOUNT}:function:iw-shop-main-web`)}`,
      "lambda POST /2015-03-31/functions/iw-shop-main-web/versions",
      "lambda POST /2015-03-31/functions/iw-shop-main-web/invocations?Qualifier=2",
    ]);
    const config = fake.functions.get("eu-west-2/iw-shop-main-web")!.config;
    expect(config).toMatchObject({
      Runtime: "python3.14",
      MemorySize: 2048,
      SnapStart: { ApplyOn: "PublishedVersions" },
    });
  });

  it("uses the build's run.sh when there is no start command, and refuses neither", async () => {
    const withRun = await zipArtifact({ "run.sh": "#!/bin/sh\nexec node index.js\n" });
    const fake = fakeAccount({ artifact: withRun.bytes });
    await lambdaDeployVersion(fake.calls, spec(withRun, { start: null }));
    expect(fake.functions.get("eu-west-2/iw-shop-main-web")!.config).toMatchObject({
      Handler: "run.sh",
      Runtime: "nodejs24.x",
    });

    const bare = await zipArtifact();
    await expect(
      lambdaDeployVersion(fakeAccount({ artifact: bare.bytes }).calls, spec(bare, { start: null })),
    ).rejects.toThrow("no start command and its zip has no run.sh");
  });

  it("refuses an artifact that is not what the build recorded", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes });
    await expect(
      lambdaDeployVersion(fake.calls, spec({ ...artifact, sha256: "0".repeat(64) })),
    ).rejects.toThrow("does not match the build's SHA-256");
  });

  it("leaves a function it did not make alone", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes });
    await lambdaDeployVersion(fake.calls, spec(artifact));
    fake.functions.get("eu-west-2/iw-shop-main-web")!.tags = {};
    await expect(
      lambdaDeployVersion(fake.calls, spec(artifact, { releaseId: "rel_2" })),
    ).rejects.toThrow("was not made by Infrawrench Hosting");
  });

  it("fails a version that does not pass its health check", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes, health: 503 });
    await expect(lambdaDeployVersion(fake.calls, spec(artifact))).rejects.toThrow(
      "did not pass its health check on /healthz: status 503",
    );
  });
});

/** A one-layer OCI image layout tar, as `docker save` writes it. */
async function ociLayout(architecture: "amd64" | "arm64") {
  const layer = await gzip(writeTar([{ name: "app/server", mode: 0o755, data: text("bin") }]));
  const layerDigest = `sha256:${await sha256Hex(layer)}`;
  const config = text(
    JSON.stringify({
      architecture,
      os: "linux",
      config: { Cmd: ["/app/server"] },
      rootfs: { type: "layers", diff_ids: ["sha256:abc"] },
      history: [{ created_by: "COPY server /app/server" }],
    }),
  );
  const configDigest = `sha256:${await sha256Hex(config)}`;
  const manifest = text(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: {
        mediaType: "application/vnd.oci.image.config.v1+json",
        digest: configDigest,
        size: config.length,
      },
      layers: [
        {
          mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
          digest: layerDigest,
          size: layer.length,
        },
      ],
    }),
  );
  const manifestDigest = `sha256:${await sha256Hex(manifest)}`;
  const index = text(
    JSON.stringify({
      schemaVersion: 2,
      manifests: [
        {
          mediaType: "application/vnd.oci.image.manifest.v1+json",
          digest: manifestDigest,
          size: manifest.length,
          platform: { os: "linux", architecture },
        },
      ],
    }),
  );
  const blob = (digest: string) => `blobs/sha256/${digest.slice(7)}`;
  const bytes = writeTar([
    { name: "oci-layout", mode: 0o644, data: text('{"imageLayoutVersion":"1.0.0"}') },
    { name: "index.json", mode: 0o644, data: index },
    { name: blob(manifestDigest), mode: 0o644, data: manifest },
    { name: blob(configDigest), mode: 0o644, data: config },
    { name: blob(layerDigest), mode: 0o644, data: layer },
  ]);
  return { bytes, sha256: await sha256Hex(bytes), layerDigest };
}

describe("lambdaDeployVersion (container image)", () => {
  it("pushes the image with the adapter added to a tagged repository and deploys it by digest", async () => {
    const image = await ociLayout("arm64");
    const layerZip = appendZipFile(
      appendZipFile(EMPTY_ZIP, "bootstrap", text("#!/bin/bash\n"), 0o755),
      "extensions/lambda-adapter",
      text("adapter-binary"),
      0o755,
    );
    const fake = fakeAccount({ artifact: image.bytes, layerZip });
    const version = await lambdaDeployVersion(
      fake.calls,
      spec(image, {
        artifact: {
          kind: "container-image",
          url: ARTIFACT_URL,
          sha256: image.sha256,
          sizeBytes: image.bytes.length,
        },
        start: null,
      }),
    );

    const repo = fake.repos.get("iw-shop-main-web")!;
    expect(repo.tags).toEqual(TAGS);
    const manifestText = repo.images.get("r-rel_1")!;
    const manifest = JSON.parse(manifestText);
    expect(manifest.layers).toHaveLength(2);
    expect(manifest.layers[0].digest).toBe(image.layerDigest);
    // The adapter layer holds /opt/extensions/lambda-adapter from the published layer.
    const added = fake.blobs.get(manifest.layers[1].digest)!;
    const { gunzip } = await import("../deploy-archive.js");
    const files = readTar(await gunzip(added));
    expect(new TextDecoder().decode(files.get("opt/extensions/lambda-adapter"))).toBe(
      "adapter-binary",
    );
    const config = JSON.parse(new TextDecoder().decode(fake.blobs.get(manifest.config.digest)));
    expect(config.rootfs.diff_ids).toHaveLength(2);
    expect(config.history).toHaveLength(2);

    const fn = fake.functions.get("eu-west-2/iw-shop-main-web")!;
    const digest = `sha256:${await sha256Hex(text(manifestText))}`;
    expect(fn.config).toMatchObject({
      PackageType: "Image",
      Code: { ImageUri: `${ACCOUNT}.dkr.ecr.eu-west-2.amazonaws.com/iw-shop-main-web@${digest}` },
      Architectures: ["arm64"],
      SnapStart: { ApplyOn: "None" },
    });
    expect(fn.config["Runtime"]).toBeUndefined();
    expect(fn.config["Environment"]).toEqual({
      Variables: expect.not.objectContaining({ AWS_LAMBDA_EXEC_WRAPPER: expect.anything() }),
    });
    expect(version.data).toEqual({
      functionName: "iw-shop-main-web",
      packageType: "Image",
      releaseId: "rel_1",
      repository: "iw-shop-main-web",
      imageTag: "r-rel_1",
    });
  });
});

const handle = (version: string): DeployedVersion => ({
  id: `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:iw-shop-main-web`,
  version,
  region: "eu-west-2",
  label: `lambda iw-shop-main-web:${version}`,
  data: { functionName: "iw-shop-main-web", packageType: "Zip" },
});

async function deployedTwice() {
  const artifact = await zipArtifact();
  const fake = fakeAccount({ artifact: artifact.bytes });
  await lambdaDeployVersion(fake.calls, spec(artifact));
  await lambdaDeployVersion(fake.calls, spec(artifact, { releaseId: "rel_2" }));
  return fake;
}

describe("invoke details, promote and prune", () => {
  it("tells the router the regional endpoint, the function and the version", () => {
    expect(lambdaInvokeDetails(handle("7"))).toEqual({
      protocol: "aws-lambda",
      endpoint: "https://lambda.eu-west-2.amazonaws.com",
      region: "eu-west-2",
      resource: "iw-shop-main-web",
      qualifier: "7",
    });
  });

  it("creates the live alias, then moves it", async () => {
    const fake = await deployedTwice();
    await lambdaPromote(fake.calls, handle("1"));
    expect(fake.functions.get("eu-west-2/iw-shop-main-web")!.alias).toEqual({
      FunctionVersion: "1",
    });
    await lambdaPromote(fake.calls, handle("2"));
    expect(fake.functions.get("eu-west-2/iw-shop-main-web")!.alias).toEqual({
      FunctionVersion: "2",
    });
  });

  it("refuses to prune the alias's version, prunes another, and succeeds when it is gone", async () => {
    const fake = await deployedTwice();
    await lambdaPromote(fake.calls, handle("2"));
    await expect(lambdaPrune(fake.calls, handle("2"))).rejects.toThrow(
      "what the live alias serves",
    );
    await lambdaPrune(fake.calls, handle("1"));
    expect(
      fake.functions.get("eu-west-2/iw-shop-main-web")!.versions.map((v) => v.Version),
    ).toEqual(["2"]);
    await lambdaPrune(fake.calls, handle("1"));
  });
});

describe("lambdaListTagged", () => {
  it("lists every version of hosting's functions with its release", async () => {
    const fake = await deployedTwice();
    const found = await lambdaListTagged(fake.calls, DEPLOY_TAG, ["eu-west-2", "us-east-1"]);
    expect(found.map((f) => [f.handle.version, f.tags[DEPLOY_RELEASE_TAG]])).toEqual([
      ["1", "rel_1"],
      ["2", "rel_2"],
    ]);
    expect(found[0]!.tags[DEPLOY_TAG]).toBe("org_1");
    expect(await lambdaListTagged(fake.calls, "some-other-tag", ["eu-west-2"])).toEqual([]);
  });
});

describe("lambdaRouterCredentials", () => {
  it("assumes a role trusted by the connection, narrowed to the one function for an hour", async () => {
    const fake = await deployedTwice();
    const creds = await lambdaRouterCredentials(fake.calls, handle("2"));
    expect(creds).toEqual({
      accessKeyId: "ASIAROUTER",
      secretAccessKey: "router-secret",
      sessionToken: "router-token",
      expiresAt: "2026-12-02T01:00:00.000Z",
    });
    const roleName = await routerRoleName(USER);
    const role = fake.roles.get(roleName)!;
    expect(JSON.parse(role.trust).Statement[0].Principal).toEqual({ AWS: USER });
    expect(JSON.parse(role.inline.get("invoke-hosted-functions")!).Statement[0]).toEqual({
      Effect: "Allow",
      Action: "lambda:InvokeFunction",
      Resource: `arn:aws:lambda:*:${ACCOUNT}:function:iw-*`,
    });
    const call = fake.assumed[0]!;
    expect(call["RoleArn"]).toBe(role.arn);
    expect(call["DurationSeconds"]).toBe("3600");
    expect(JSON.parse(call["Policy"]!).Statement[0].Resource).toEqual([
      `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:iw-shop-main-web`,
      `arn:aws:lambda:eu-west-2:${ACCOUNT}:function:iw-shop-main-web:*`,
    ]);
    // The role is made once per connection.
    fake.writes.length = 0;
    await lambdaRouterCredentials(fake.calls, handle("1"));
    expect(fake.writes.filter((w) => w.startsWith("iam"))).toEqual([]);
  });
});

describe("lambdaTeardown", () => {
  it("removes the function, its repository and, once nothing is left, the roles", async () => {
    const fake = await deployedTwice();
    fake.repos.set("iw-shop-main-web", { tags: TAGS, images: new Map() });
    await lambdaRouterCredentials(fake.calls, handle("2"));
    await lambdaTeardown(fake.calls, "lambda", "eu-west-2", "iw-shop-main-web");
    expect(fake.functions.size).toBe(0);
    expect(fake.repos.size).toBe(0);
    expect(fake.roles.size).toBe(0);
    // Already gone: still succeeds.
    await lambdaTeardown(fake.calls, "lambda", "eu-west-2", "iw-shop-main-web");
  });

  it("keeps the roles while another hosted function remains", async () => {
    const artifact = await zipArtifact();
    const fake = fakeAccount({ artifact: artifact.bytes });
    await lambdaDeployVersion(fake.calls, spec(artifact));
    await lambdaDeployVersion(
      fake.calls,
      spec(artifact, { name: "iw-shop-main-api", releaseId: "rel_9" }),
    );
    await lambdaTeardown(fake.calls, "lambda", "eu-west-2", "iw-shop-main-web");
    expect([...fake.functions.keys()]).toEqual(["eu-west-2/iw-shop-main-api"]);
    expect(fake.roles.has(EXEC_ROLE)).toBe(true);
  });
});
