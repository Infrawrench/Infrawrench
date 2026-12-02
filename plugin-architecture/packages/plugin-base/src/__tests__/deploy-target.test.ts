import { describe, expect, it } from "vitest";

import type { DeployTargetDeclaration, DeployTargetKindDeclaration } from "../deploy-target.js";
import { clientContractProblems } from "../define-plugin.js";
import { deployTargetProblems } from "../test-harness.js";
import { pluginManifestSchema, validate } from "../validation/index.js";

const lambda: DeployTargetKindDeclaration = {
  id: "functions",
  label: "Functions",
  accepts: ["zip", "container-image"],
  invoke: "aws-lambda",
  limits: {
    websockets: false,
    streaming: false,
    maxRequestBodyBytes: 4 * 1024 * 1024,
    maxDurationSeconds: 900,
  },
  memoryOptionsMb: [128, 512, 1024],
};

const service: DeployTargetKindDeclaration = {
  id: "service",
  label: "Service",
  accepts: ["container-image"],
  invoke: "http",
  limits: {
    websockets: true,
    streaming: true,
    maxRequestBodyBytes: null,
    maxDurationSeconds: null,
  },
};

const fn = () => undefined;
const fullClient = {
  deployPreflight: fn,
  deployVersion: fn,
  deployInvokeDetails: fn,
  deployPromote: fn,
  deployPrune: fn,
  deployTeardown: fn,
  deployListTagged: fn,
  deployRouterCredentials: fn,
};

const problems = (declaration: DeployTargetDeclaration, client: object = fullClient) =>
  deployTargetProblems({ deployTarget: declaration }, client);

describe("deployTargetProblems", () => {
  it("accepts a sound declaration, and a plugin that declares none", () => {
    expect(problems({ targets: [lambda, service] })).toEqual([]);
    expect(deployTargetProblems({}, {})).toEqual([]);
  });

  it("refuses a target id declared twice", () => {
    expect(problems({ targets: [lambda, { ...lambda, label: "Again" }] })).toEqual([
      "deployTarget.targets[functions] is declared more than once",
    ]);
  });

  it("refuses an empty or repeated accepts list", () => {
    expect(problems({ targets: [{ ...lambda, accepts: [] }] })).toContain(
      "deployTarget.targets[functions].accepts is empty",
    );
    expect(problems({ targets: [{ ...lambda, accepts: ["zip", "zip"] }] })).toContain(
      "deployTarget.targets[functions].accepts names an artifact kind twice",
    );
  });

  it("makes a target the router does not reach over plain HTTP need deployRouterCredentials", () => {
    const { deployRouterCredentials: _omitted, ...withoutCredentials } = fullClient;
    expect(problems({ targets: [lambda] }, withoutCredentials)).toEqual([
      "deployTarget.targets[functions].invoke is aws-lambda but the client has no deployRouterCredentials()",
    ]);
    // An HTTP target is reached without credentials.
    expect(problems({ targets: [service] }, withoutCredentials)).toEqual([]);
    // A bearer-http target needs a token from somewhere.
    expect(
      problems({ targets: [{ ...service, invoke: "bearer-http" }] }, withoutCredentials),
    ).toEqual([
      "deployTarget.targets[service].invoke is bearer-http but the client has no deployRouterCredentials()",
    ]);
  });

  it("refuses limits a route table could not be checked against", () => {
    const bad = {
      ...lambda,
      limits: { ...lambda.limits, maxRequestBodyBytes: 0, maxDurationSeconds: 1.5 },
    };
    expect(problems({ targets: [bad] })).toEqual([
      "deployTarget.targets[functions].limits.maxRequestBodyBytes is not a positive integer",
      "deployTarget.targets[functions].limits.maxDurationSeconds is not between 1 and 86400",
    ]);
    const forever = { ...lambda, limits: { ...lambda.limits, maxDurationSeconds: 100_000 } };
    expect(problems({ targets: [forever] })).toHaveLength(1);
  });

  it("wants memory sizes smallest first, and none rather than an empty list", () => {
    expect(problems({ targets: [{ ...lambda, memoryOptionsMb: [512, 128] }] })).toEqual([
      "deployTarget.targets[functions].memoryOptionsMb is not strictly ascending",
    ]);
    expect(problems({ targets: [{ ...lambda, memoryOptionsMb: [] }] })).toEqual([
      "deployTarget.targets[functions].memoryOptionsMb is empty (leave it out instead)",
    ]);
  });

  it("refuses a help link that is not https and an id that is not kebab-case", () => {
    expect(
      problems({
        targets: [{ ...lambda, id: "Functions" }],
        helpLink: { label: "Grant", url: "http://example.test" },
      }),
    ).toEqual([
      "deployTarget.targets[Functions].id is not lowercase kebab-case",
      "deployTarget.helpLink.url is not https",
    ]);
  });
});

describe("deployTarget in MANIFEST_REQUIREMENTS", () => {
  const manifest = {
    id: "demo",
    displayName: "Demo",
    logoSvg: "<svg/>",
    egressHosts: ["api.example.test"],
    credentialFields: [{ key: "token", label: "Token", sensitive: true }],
    deployTarget: { targets: [lambda] },
  };

  it("obliges every deploy method but the router credentials", () => {
    expect(clientContractProblems({ manifest, resourceTypes: [] }, {})).toEqual([
      "manifest.deployTarget is declared but the client has no deployPreflight()",
      "manifest.deployTarget is declared but the client has no deployVersion()",
      "manifest.deployTarget is declared but the client has no deployInvokeDetails()",
      "manifest.deployTarget is declared but the client has no deployPromote()",
      "manifest.deployTarget is declared but the client has no deployPrune()",
      "manifest.deployTarget is declared but the client has no deployTeardown()",
      "manifest.deployTarget is declared but the client has no deployListTagged()",
    ]);
    expect(clientContractProblems({ manifest, resourceTypes: [] }, fullClient)).toEqual([]);
  });

  it("validates with the manifest schema, and refuses a target that accepts nothing", () => {
    const ok = validate(pluginManifestSchema, manifest);
    expect(ok.success ? [] : ok.issues).toEqual([]);
    const empty = validate(pluginManifestSchema, {
      ...manifest,
      deployTarget: { targets: [{ ...lambda, accepts: [] }] },
    });
    expect(empty.success).toBe(false);
    const none = validate(pluginManifestSchema, { ...manifest, deployTarget: { targets: [] } });
    expect(none.success).toBe(false);
    const bearer = validate(pluginManifestSchema, {
      ...manifest,
      deployTarget: { targets: [{ ...service, invoke: "bearer-http" }] },
    });
    expect(bearer.success ? [] : bearer.issues).toEqual([]);
  });
});
