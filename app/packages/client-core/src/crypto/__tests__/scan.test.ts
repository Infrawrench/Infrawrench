import { describe, expect, it } from "vitest";
import {
  CRYPTO_LIBRARIES,
  CRYPTO_SCAN_DEFAULTS,
  SCANNER_VERSION,
  classifyScanPath,
  CRYPTO_TEST_PATH_PATTERN,
  cryptoAssetKey,
  cryptoAssetKeyParts,
  cryptoRuleTitle,
  CRYPTO_SCAN_RULE_IDS,
  diffIntroduced,
  lexSource,
  maskComments,
  scanCryptoFile,
  scanFiles,
  isTestScanPath,
  shouldScanPath,
  splitSshAlgorithmList,
  splitTlsGroupList,
  type CryptoAsset,
  type TerraformCryptoAttribute,
  type TerraformCryptoAttributes,
} from "..";

const NODE_RSA = `import { generateKeyPairSync } from "node:crypto";\nconst pair = generateKeyPairSync("rsa", { modulusLength: 2048 });\n`;

const scan = (path: string, content: string) => scanCryptoFile({ path, content }).assets;

describe("which paths are tests", () => {
  const tests = [
    "packages/core/src/crypto/__tests__/asn1.test.ts",
    "src/auth.test.ts",
    "src/auth.spec.tsx",
    "pkg/keys/keys_test.go",
    "tests/test_keys.py",
    "lib/test_keys.py",
    "conftest.py",
    "spec/models/user_spec.rb",
    "src/test/java/com/acme/KeysTest.java",
    "Tests/AppTests/KeysTests.swift",
    "internal/testdata/server.pem",
    "test/fixtures/key.pem",
    "e2e/login.ts",
    "./src\\__mocks__\\crypto.ts",
  ];
  const notTests = [
    "src/auth.ts",
    "src/attestation.ts",
    "src/contest.ts",
    "src/testing-utils.ts",
    "cmd/latest/main.go",
    "lib/protest.py",
    "src/Contest.java",
    "deploy/certs/server.pem",
  ];

  it("names test files and test directories", () => {
    for (const path of tests) expect(isTestScanPath(path), path).toBe(true);
    for (const path of notTests) expect(isTestScanPath(path), path).toBe(false);
  });

  it("is a pattern Postgres reads the same way: no escapes or classes only JavaScript knows", () => {
    expect(CRYPTO_TEST_PATH_PATTERN).not.toMatch(/\\[dwsbDWSB]|\(\?/);
  });
});

describe("which paths are read", () => {
  it("reads source, configuration, manifests and key files", () => {
    const read: [string, string][] = [
      ["src/app.ts", "js"],
      ["cmd/main.go", "go"],
      ["lib/keys.py", "python"],
      ["Dockerfile", "dockerfile"],
      ["docker/Dockerfile.prod", "dockerfile"],
      ["infra/main.tf", "hcl"],
      ["deploy/cert.yaml", "yaml"],
      ["etc/ssh/sshd_config", "sshconfig"],
      ["etc/ssh/sshd_config.d/10-kex.conf", "sshconfig"],
      ["home/.ssh/config", "sshconfig"],
      ["etc/nginx/nginx.conf", "config"],
      ["go.mod", "gomod"],
      ["requirements-dev.txt", "requirements"],
      ["certs/server.pem", "text"],
      ["home/.ssh/authorized_keys", "text"],
      ["bin/deploy", "text"],
      [".env.production", "config"],
      ["./src\\win\\app.ts", "js"],
    ];
    for (const [path, language] of read) {
      expect(classifyScanPath(path), path).toEqual({ scan: true, language });
    }
  });

  it("skips dependencies, lockfiles, generated files and what it has no rules for", () => {
    const skipped: [string, string][] = [
      ["node_modules/jose/dist/index.js", "excluded-directory"],
      ["vendor/golang.org/x/crypto/ssh/keys.go", "excluded-directory"],
      ["services/api/node_modules/x/y.js", "excluded-directory"],
      [".git/config", "excluded-directory"],
      ["package-lock.json", "lockfile"],
      ["pnpm-lock.yaml", "lockfile"],
      ["go.sum", "lockfile"],
      ["Cargo.lock", "lockfile"],
      ["static/app.min.js", "generated"],
      ["api/service.pb.go", "generated"],
      ["src/routes.gen.ts", "generated"],
      ["types/index.d.ts", "generated"],
      ["docs/readme.md", "unsupported"],
      ["assets/logo.png", "unsupported"],
      [".gitignore", "unsupported"],
    ];
    for (const [path, reason] of skipped) {
      expect(classifyScanPath(path), path).toEqual({ scan: false, reason });
      expect(shouldScanPath(path)).toBe(false);
    }
    // A directory merely named like one is read: `vendor.ts` is not `vendor/`.
    expect(shouldScanPath("src/vendor.ts")).toBe(true);
  });
});

describe("caps are reported, never silent", () => {
  it("reports an empty result when nothing was capped", () => {
    const result = scanFiles([{ path: "a.ts", content: NODE_RSA }]);
    expect(result).toMatchObject({
      scannerVersion: SCANNER_VERSION,
      filesScanned: 1,
      skipped: [],
      skippedCounts: {},
      capsHit: [],
    });
    expect(result.bytesScanned).toBe(NODE_RSA.length);
    expect(result.assets).toHaveLength(1);
  });

  it("skips a file over the size cap and says so", () => {
    const big = `${NODE_RSA}// ${"x".repeat(CRYPTO_SCAN_DEFAULTS.maxFileBytes)}\n`;
    const result = scanFiles([
      { path: "big.ts", content: big },
      { path: "ok.ts", content: NODE_RSA },
    ]);
    expect(
      result.assets.map((asset) => asset.location.kind === "file" && asset.location.path),
    ).toEqual(["ok.ts"]);
    expect(result.skipped).toEqual([{ path: "big.ts", reason: "too-large" }]);
    expect(result.skippedCounts).toEqual({ "too-large": 1 });
    expect(result.capsHit).toEqual(["file-size"]);
  });

  it("measures the size cap in bytes, not characters", () => {
    const result = scanCryptoFile(
      { path: "a.ts", content: "é".repeat(600) },
      { maxFileBytes: 1000 },
    );
    expect(result.skipped).toBe("too-large");
  });

  it("stops at the file cap and lists what it left out", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts"].map((path) => ({ path, content: NODE_RSA }));
    const result = scanFiles(files, { maxFiles: 2 });
    expect(result.filesScanned).toBe(2);
    expect(result.skipped).toEqual([
      { path: "c.ts", reason: "file-cap" },
      { path: "d.ts", reason: "file-cap" },
    ]);
    expect(result.capsHit).toEqual(["file-count"]);
  });

  it("stops at the total byte cap and lists what it left out", () => {
    const files = ["a.ts", "b.ts", "c.ts"].map((path) => ({ path, content: NODE_RSA }));
    const result = scanFiles(files, { maxTotalBytes: NODE_RSA.length * 2 });
    expect(result.filesScanned).toBe(2);
    expect(result.skipped).toEqual([{ path: "c.ts", reason: "total-bytes-cap" }]);
    expect(result.capsHit).toEqual(["total-bytes"]);
  });

  it("keeps the first assets of a file past the asset cap and says the file was cut", () => {
    const content = `import { createECDH } from "node:crypto";\n${'createECDH("prime256v1");\n'.repeat(10)}`;
    const result = scanFiles([{ path: "many.ts", content }], { maxAssetsPerFile: 3 });
    expect(result.assets).toHaveLength(3);
    expect(result.filesScanned).toBe(1);
    expect(result.skipped).toEqual([{ path: "many.ts", reason: "asset-cap" }]);
    expect(result.capsHit).toEqual(["assets-per-file"]);
  });

  it("skips binaries, generated and minified files, and lists them", () => {
    const result = scanFiles([
      { path: "blob.ts", content: new Uint8Array([0x69, 0x6d, 0x00, 0x70]) },
      { path: "text-with-nul.ts", content: "a\u0000b" },
      { path: "gen.go", content: `// Code generated by protoc-gen-go. DO NOT EDIT.\n${NODE_RSA}` },
      { path: "bundle.js", content: `${NODE_RSA}${"x".repeat(30_000)}` },
    ]);
    expect(result.assets).toEqual([]);
    expect(result.skipped).toEqual([
      { path: "blob.ts", reason: "binary" },
      { path: "bundle.js", reason: "generated" },
      { path: "gen.go", reason: "generated" },
      { path: "text-with-nul.ts", reason: "binary" },
    ]);
    expect(result.skippedCounts).toEqual({ binary: 2, generated: 2 });
    expect(result.capsHit).toEqual([]);
  });

  it("counts what it has no rules for without listing it", () => {
    const result = scanFiles([
      { path: "node_modules/a/index.js", content: NODE_RSA },
      { path: "yarn.lock", content: "" },
      { path: "README.md", content: "generateKeyPairSync('rsa')" },
    ]);
    expect(result.assets).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.skippedCounts).toEqual({ "excluded-directory": 1, lockfile: 1, unsupported: 1 });
  });

  it("caps the skipped list itself, and says that too", () => {
    const files = Array.from({ length: 5 }, (_, i) => ({ path: `f${i}.ts`, content: "a\u0000" }));
    const result = scanFiles(files, { maxSkippedListed: 2 });
    expect(result.skipped).toHaveLength(2);
    expect(result.skippedCounts).toEqual({ binary: 5 });
    expect(result.capsHit).toEqual(["skipped-list"]);
  });

  it("reads lazily: nothing past the cap is decoded", () => {
    let pulled = 0;
    function* files() {
      for (let i = 0; i < 5; i++) {
        pulled++;
        yield { path: `f${i}.ts`, content: NODE_RSA };
      }
    }
    const result = scanFiles(files(), { maxFiles: 1 });
    expect(pulled).toBe(5);
    expect(result.filesScanned).toBe(1);
    expect(result.skippedCounts).toEqual({ "file-cap": 4 });
  });

  it("returns assets sorted, whatever order the files came in", () => {
    const a = scanFiles([
      { path: "b.ts", content: NODE_RSA },
      { path: "a.ts", content: NODE_RSA },
    ]);
    const b = scanFiles([
      { path: "a.ts", content: NODE_RSA },
      { path: "b.ts", content: NODE_RSA },
    ]);
    expect(a).toEqual(b);
  });
});

describe("lexers", () => {
  const visible = (language: Parameters<typeof lexSource>[1], text: string) =>
    maskComments(text, lexSource(text, language));

  it("blanks comments and keeps offsets", () => {
    const text = "a(); // b()\n/* c()\n d() */ e();\n";
    const masked = visible("js", text);
    expect(masked).toHaveLength(text.length);
    expect(masked).toBe("a();       \n      \n        e();\n");
  });

  it("does not take a comment marker inside a string for a comment", () => {
    expect(visible("js", `const url = "https://x.test"; f();`)).toContain("f();");
    expect(visible("python", `u = "a # b"; f()`)).toContain("f()");
    expect(visible("yaml", `key: "a # b" # real`)).toBe(`key: "a # b"       `);
    expect(visible("shell", `echo "$#" 'a # b' # real`)).toBe(`echo "$#" 'a # b'       `);
    expect(visible("hcl", `a = "x # y" # c\nb = 1 // d\n`)).toBe(`a = "x # y"    \nb = 1     \n`);
  });

  it("knows each family's comments", () => {
    expect(visible("rust", "/* a /* nested */ still */ fn x<'a>() {}")).toBe(
      `${" ".repeat(26)} fn x<'a>() {}`,
    );
    expect(visible("php", "<?php\n# old\n#[Attr]\nf();")).toBe("<?php\n     \n#[Attr]\nf();");
    expect(visible("ruby", "a\n=begin\nb\n=end\nc\n")).toBe("a\n      \n \n    \nc\n");
    expect(visible("xml", "<a><!-- <b/> --></a>")).toBe(`<a>${" ".repeat(13)}</a>`);
    expect(visible("config", "; ini comment\nkey = a;b\n")).toBe("             \nkey = a;b\n");
    expect(visible("c", "#include <openssl/rsa.h>\n")).toBe("#include <openssl/rsa.h>\n");
  });

  it("never matches commented-out code, in any comment form", () => {
    const head = `import { generateKeyPairSync } from "node:crypto";\n`;
    expect(scan("a.ts", `${head}// generateKeyPairSync("rsa");\n`)).toEqual([]);
    expect(scan("a.ts", `${head}/*\n generateKeyPairSync("rsa");\n*/\n`)).toEqual([]);
    expect(scan("a.ts", `${head}/** @example generateKeyPairSync("rsa") */\n`)).toEqual([]);
    expect(
      scan("a.ts", `${head}const doc = 'call generateKeyPairSync("rsa") to make one';\n`),
    ).toEqual([]);
    expect(scan("a.ts", `${head}generateKeyPairSync("rsa");\n`)).toHaveLength(1);
  });

  it("does not match a call inside a Python doc string, but reads an algorithm inside a string", () => {
    const head = "from cryptography.hazmat.primitives.asymmetric import rsa\n";
    expect(
      scan("a.py", `${head}def f():\n    """Use rsa.generate_private_key(key_size=2048)."""\n`),
    ).toEqual([]);
    expect(
      scan("a.py", `${head}key = rsa.generate_private_key(65537, key_size=3072)\n`)[0],
    ).toMatchObject({ keySize: 3072 });
  });

  it("needs the import as well as the call", () => {
    expect(scan("a.go", `package main\nvar k, _ = rsa.GenerateKey(r, 2048)\n`)).toEqual([]);
    expect(
      scan("a.go", `package main\nimport "crypto/rsa"\nvar k, _ = rsa.GenerateKey(r, 2048)\n`),
    ).toHaveLength(1);
    // An import that is itself commented out is no import.
    expect(
      scan("a.go", `package main\n// import "crypto/rsa"\nvar k, _ = rsa.GenerateKey(r, 2048)\n`),
    ).toEqual([]);
  });

  it("reads a shell command continued across lines, and one that is quoted", () => {
    expect(scan("x.sh", "openssl req -x509 \\\n  -newkey ec \\\n  -out c.pem\n")[0]).toMatchObject({
      ruleId: "shell.openssl.req-newkey",
      location: { line: 1, column: 1 },
    });
    expect(scan("x.sh", `sh -c "ssh-keygen -t ed25519 -f key"\n`)[0]).toMatchObject({
      algorithm: "Ed25519",
    });
    expect(scan("bin/setup", "#!/usr/bin/env bash\nopenssl genrsa 4096\n")[0]).toMatchObject({
      keySize: 4096,
    });
  });
});

describe("preference lists in configuration", () => {
  it("splits group lists as each format writes them", () => {
    expect(splitTlsGroupList("X25519MLKEM768:X25519:P-256")).toEqual([
      "X25519MLKEM768",
      "X25519",
      "P-256",
    ]);
    expect(splitTlsGroupList("*X25519MLKEM768 / ?X25519:-P-256")).toEqual([
      "X25519MLKEM768",
      "X25519",
    ]);
    expect(splitTlsGroupList("tls.X25519MLKEM768, tls.CurveP256")).toEqual([
      "X25519MLKEM768",
      "CurveP256",
    ]);
    expect(splitTlsGroupList('["X25519", "P-256"]')).toEqual(["X25519", "P-256"]);
    expect(splitSshAlgorithmList("^a,b")).toEqual({ names: ["a", "b"], modifier: "^" });
    expect(splitSshAlgorithmList("ssh.KeyExchangeMLKEM768X25519, ssh.KeyAlgoRSA").names).toEqual([
      "MLKEM768X25519",
      "RSA",
    ]);
  });

  it("is hybrid only with the hybrid first, in sshd_config", () => {
    const kex = (list: string) => scan("sshd_config", `KexAlgorithms ${list}\n`)[0]!;
    expect(kex("mlkem768x25519-sha256,curve25519-sha256")).toMatchObject({
      status: "hybrid",
      priority: 4,
    });
    expect(kex("sntrup761x25519-sha512@openssh.com,curve25519-sha256").status).toBe("hybrid");
    expect(kex("curve25519-sha256,mlkem768x25519-sha256")).toMatchObject({
      status: "vulnerable",
      priority: 1,
      algorithm: "X25519",
      detail: { hybridOffered: true },
    });
    expect(kex("diffie-hellman-group14-sha256")).toMatchObject({
      status: "vulnerable",
      algorithm: "DH",
    });
    expect(kex("^mlkem768x25519-sha256").status).toBe("hybrid");
  });

  it("does not guess when sshd's list only edits the defaults", () => {
    for (const list of ["+diffie-hellman-group14-sha256", "-mlkem768x25519-sha256"]) {
      const asset = scan("sshd_config", `KexAlgorithms ${list}\n`)[0]!;
      expect(asset).toMatchObject({ status: "unknown", priority: 1 });
      expect(asset.detail.note).toMatch(/OpenSSH defaults/);
    }
  });

  it("reads post-quantum SSH signature algorithms", () => {
    const host = (list: string) => scan("sshd_config", `HostKeyAlgorithms ${list}\n`)[0]!;
    expect(host("ssh-mldsa-65").status).toBe("pq");
    expect(host("ssh-mldsa44-ed25519,ssh-ed25519").status).toBe("hybrid");
    expect(host("ssh-ed25519,ssh-mldsa44-ed25519")).toMatchObject({
      status: "vulnerable",
      priority: 2,
    });
  });

  it("is hybrid in Go when the hybrid group is anywhere in CurvePreferences", () => {
    const go = (list: string) =>
      scan(
        "tls.go",
        `package x\nimport "crypto/tls"\nvar c = tls.Config{CurvePreferences: []tls.CurveID{${list}}}\n`,
      )[0]!;
    expect(go("tls.X25519, tls.X25519MLKEM768")).toMatchObject({
      status: "hybrid",
      algorithm: "X25519MLKEM768",
    });
    expect(go("tls.X25519, tls.CurveP256")).toMatchObject({
      status: "vulnerable",
      algorithm: "X25519",
    });
  });

  it("ignores a Groups key that is not a list of TLS groups", () => {
    expect(scan("app.ini", "Groups = admin:staff\n")).toEqual([]);
    expect(scan("openssl.cnf", "Groups = X25519:P-256\n")).toHaveLength(1);
  });
});

describe("cert-manager", () => {
  const certificate = (spec: string) =>
    scan(
      "cert.yaml",
      `apiVersion: cert-manager.io/v1\nkind: Certificate\nmetadata:\n  name: c\nspec:\n  secretName: c\n${spec}`,
    );

  it("reads the algorithm and what size means for it", () => {
    expect(certificate("  privateKey:\n    algorithm: RSA\n    size: 4096\n")[0]).toMatchObject({
      algorithm: "RSA",
      keySize: 4096,
      usage: "certificate",
      confidence: "confirmed",
    });
    expect(certificate("  privateKey:\n    size: 384\n    algorithm: ECDSA\n")[0]).toMatchObject({
      curve: "P-384",
    });
    expect(certificate("  privateKey:\n    algorithm: Ed25519\n")[0]).toMatchObject({
      algorithm: "Ed25519",
    });
    expect(certificate("  privateKey:\n    algorithm: MLDSA\n    size: 65\n")[0]).toMatchObject({
      algorithm: "ML-DSA-65",
      status: "pq",
    });
  });

  it("treats a missing algorithm as the RSA 2048 it becomes", () => {
    for (const spec of ["", "  privateKey:\n    rotationPolicy: Always\n"]) {
      expect(certificate(spec)).toEqual([
        expect.objectContaining({
          ruleId: "k8s.cert-manager.default-private-key",
          algorithm: "RSA",
          keySize: 2048,
          confidence: "likely",
          location: { kind: "file", path: "cert.yaml", line: 2, column: 1 },
        }),
      ]);
    }
  });

  it("reads each document of a multi-document file, and marks a CA", () => {
    const one =
      "apiVersion: cert-manager.io/v1\nkind: Certificate\nmetadata:\n  name: a\nspec:\n  isCA: true\n";
    const two =
      "apiVersion: cert-manager.io/v1\nkind: Certificate\nmetadata:\n  name: b\nspec:\n  privateKey:\n    algorithm: ECDSA\n";
    const assets = scan("certs.yaml", `${one}---\n${two}---\napiVersion: v1\nkind: Service\n`);
    expect(
      assets.map((asset) => [
        asset.algorithm,
        asset.location.kind === "file" && asset.location.line,
      ]),
    ).toEqual([
      ["RSA", 2],
      ["ECDSA", 14],
    ]);
  });

  it("leaves other kinds alone", () => {
    expect(
      scan("i.yaml", "apiVersion: cert-manager.io/v1\nkind: Issuer\nmetadata:\n  name: i\n"),
    ).toEqual([]);
  });
});

describe("Terraform hook", () => {
  const attributes: TerraformCryptoAttributes = new Map([
    [
      "example_listener",
      new Map<string, TerraformCryptoAttribute>([
        [
          "ssl_policy",
          {
            role: "tls-policy",
            values: {
              "Policy-PQ": ["X25519MLKEM768", "X25519"],
              "Policy-Old": ["X25519", "P-256"],
            },
          },
        ],
        ["host", { role: "endpoint" }],
      ]),
    ],
    [
      "example_key",
      new Map<string, TerraformCryptoAttribute>([
        ["spec", { role: "stored-key" }],
        ["tls.key_algorithm", { role: "certificate-key" }],
      ]),
    ],
  ]);
  const tf = (content: string) =>
    scanCryptoFile({ path: "main.tf", content }, { terraformCryptoAttributes: attributes }).assets;

  it("names no attribute itself: without the map a .tf file has nothing to say", () => {
    expect(scan("main.tf", `resource "example_key" "k" {\n  spec = "RSA_2048"\n}\n`)).toEqual([]);
  });

  it("classifies a literal directly, or through the plugin's vocabulary", () => {
    expect(tf(`resource "example_key" "k" {\n  spec = "RSA_4096"\n}\n`)[0]).toMatchObject({
      ruleId: "terraform.crypto-attribute",
      algorithm: "RSA",
      keySize: 4096,
      usage: "stored-key",
      confidence: "confirmed",
      location: { kind: "file", path: "main.tf", line: 2, column: 10 },
      detail: {
        resourceType: "example_key",
        resourceName: "k",
        attribute: "spec",
        value: "RSA_4096",
      },
    });
    expect(
      tf(`resource "example_listener" "l" {\n  ssl_policy = "Policy-PQ"\n}\n`)[0],
    ).toMatchObject({
      status: "hybrid",
      usage: "key-exchange",
      detail: { list: "X25519MLKEM768,X25519" },
    });
    expect(
      tf(`resource "example_listener" "l" {\n  ssl_policy = "Policy-Old"\n}\n`)[0],
    ).toMatchObject({
      status: "vulnerable",
      priority: 1,
    });
    expect(tf(`resource "example_key" "k" {\n  spec = "ML_KEM_768"\n}\n`)[0]).toMatchObject({
      status: "pq",
    });
  });

  it("reports a value the vocabulary does not know, or an expression, as unknown", () => {
    expect(
      tf(`resource "example_listener" "l" {\n  ssl_policy = "Policy-New"\n}\n`)[0],
    ).toMatchObject({
      status: "unknown",
      confidence: "confirmed",
    });
    expect(tf(`resource "example_key" "k" {\n  spec = var.key_spec\n}\n`)[0]).toMatchObject({
      status: "unknown",
      confidence: "possible",
      priority: 2,
    });
  });

  it("reads nested blocks and lists, and only the flagged resource's own attributes", () => {
    const content = [
      `resource "example_key" "k" {`,
      `  tls {`,
      `    key_algorithm = "ECDSA_P256"`,
      `  }`,
      `  other {`,
      `    spec = "RSA_2048"`,
      `  }`,
      `  spec = ["RSA_2048", "ECC_NIST_P384"]`,
      `}`,
      `resource "unrelated_thing" "u" {`,
      `  spec = "RSA_2048"`,
      `}`,
      `locals {`,
      `  spec = "RSA_2048"`,
      `}`,
    ].join("\n");
    expect(
      tf(content).map((asset) => [asset.algorithm, asset.keySize ?? asset.curve, asset.usage]),
    ).toEqual([
      ["ECDSA", 256, "certificate"],
      ["RSA", 2048, "stored-key"],
      ["EC", 384, "stored-key"],
    ]);
  });

  it("skips endpoint fields and commented attributes", () => {
    expect(
      tf(
        `resource "example_listener" "l" {\n  host = "a.test"\n  # ssl_policy = "Policy-Old"\n}\n`,
      ),
    ).toEqual([]);
  });
});

describe("dependency manifests", () => {
  it("emits library signals: possible, usage library, priority 4", () => {
    const assets = scan(
      "package.json",
      JSON.stringify({ dependencies: { elliptic: "^6", jose: "^6", react: "^19" } }),
    );
    expect(assets).toHaveLength(2);
    for (const asset of assets) {
      expect(asset).toMatchObject({
        usage: "library",
        confidence: "possible",
        priority: 4,
        ruleId: "manifest.package-json",
      });
    }
    expect(assets.map((asset) => [asset.detail.library, asset.status])).toEqual([
      ["elliptic", "vulnerable"],
      ["jose", "unknown"],
    ]);
  });

  it("finds every listed library in its ecosystem's manifest", () => {
    const manifests: Record<keyof typeof CRYPTO_LIBRARIES, (name: string) => [string, string]> = {
      npm: (name) => ["package.json", `{\n  "devDependencies": {\n    "${name}": "1.0.0"\n  }\n}`],
      go: (name) => ["go.mod", `module x\n\nrequire ${name}/v2 v2.1.0\n`],
      pypi: (name) => ["requirements.txt", `${name}==1.0\n`],
      cargo: (name) => ["Cargo.toml", `[dependencies]\n${name} = "1"\n`],
      maven: (name) => {
        const [group, artifact] = name.replace("*", "x").split(":");
        return [
          "pom.xml",
          `<dependency><groupId>${group}</groupId><artifactId>${artifact}</artifactId></dependency>`,
        ];
      },
    };
    for (const ecosystem of Object.keys(CRYPTO_LIBRARIES) as (keyof typeof CRYPTO_LIBRARIES)[]) {
      for (const name of Object.keys(CRYPTO_LIBRARIES[ecosystem])) {
        const [path, content] = manifests[ecosystem](name);
        expect(
          scan(path, content).map((asset) => asset.usage),
          `${ecosystem} ${name}`,
        ).toEqual(["library"]);
      }
    }
  });

  it("reads pyproject, gradle and a Cargo dependency table", () => {
    expect(
      scan("pyproject.toml", `[tool.poetry.dependencies]\ncryptography = "^44"\n`),
    ).toHaveLength(1);
    expect(
      scan(
        "build.gradle",
        `dependencies { implementation 'org.bouncycastle:bcpkix-jdk18on:1.80' }`,
      ),
    ).toHaveLength(1);
    expect(scan("Cargo.toml", `[dependencies.ml-kem]\nversion = "0.2"\n`)[0]).toMatchObject({
      status: "pq",
    });
  });
});

describe("the asset key", () => {
  const first = (path: string, content: string) => scan(path, content)[0]!;

  it("survives a move, a re-indent and a line break inside the call", () => {
    const key = cryptoAssetKey(first("a.ts", NODE_RSA));
    const head = `import { generateKeyPairSync } from "node:crypto";\n`;
    expect(key).toMatch(/^ca1_[0-9a-f]{40}$/);
    expect(
      cryptoAssetKey(
        first(
          "a.ts",
          `${head}\n\n// moved down\n\nconst pair = generateKeyPairSync("rsa", { modulusLength: 2048 });\n`,
        ),
      ),
    ).toBe(key);
    expect(
      cryptoAssetKey(
        first("a.ts", `${head}      generateKeyPairSync("rsa", { modulusLength: 2048 });\n`),
      ),
    ).toBe(key);
    expect(
      cryptoAssetKey(
        first("a.ts", `${head}generateKeyPairSync(\n  "rsa",\n  { modulusLength: 2048 });\n`),
      ),
    ).not.toBe(key);
  });

  it("changes with the path, the rule's match and the algorithm", () => {
    const key = cryptoAssetKey(first("a.ts", NODE_RSA));
    expect(cryptoAssetKey(first("b.ts", NODE_RSA))).not.toBe(key);
    expect(cryptoAssetKey(first("a.ts", NODE_RSA.replace("2048", "4096")))).not.toBe(key);
    expect(cryptoAssetKey(first("a.ts", NODE_RSA.replace('"rsa"', '"ec"')))).not.toBe(key);
  });

  it("does not change with status, priority, confidence, line or column", () => {
    const asset = first("a.ts", NODE_RSA);
    const changed: CryptoAsset = {
      ...asset,
      status: "unknown",
      priority: 4,
      confidence: "possible",
      location: { kind: "file", path: "a.ts", line: 99, column: 7 },
    };
    expect(cryptoAssetKey(changed)).toBe(cryptoAssetKey(asset));
  });

  it("gives identical calls in one file their own keys", () => {
    const content = `${NODE_RSA}const again = generateKeyPairSync("rsa", { modulusLength: 2048 });\n`;
    const assets = scan("a.ts", content);
    expect(assets.map((asset) => asset.detail.occurrence)).toEqual([1, 2]);
    expect(new Set(assets.map(cryptoAssetKey)).size).toBe(2);
  });

  it("keys the other kinds of location on what identifies them", () => {
    const base = {
      algorithm: "RSA",
      usage: "certificate",
      status: "vulnerable",
      priority: 2,
      confidence: "confirmed",
      ruleId: "infrastructure.field",
      detail: {},
    } as const;
    const resource: CryptoAsset = {
      ...base,
      source: "infrastructure",
      location: {
        kind: "resource",
        pluginId: "p",
        accountId: "a",
        resourceTypeId: "t",
        resourceId: "r",
        field: "keyAlgorithm",
      },
    };
    const endpoint: CryptoAsset = {
      ...base,
      source: "endpoint",
      location: { kind: "endpoint", host: "API.test", port: 443, protocol: "tls" },
    };
    const held: CryptoAsset = {
      ...base,
      source: "held-key",
      location: { kind: "held-key", store: "ssh-keys", id: "k1" },
    };
    expect(new Set([resource, endpoint, held].map(cryptoAssetKey)).size).toBe(3);
    const renamed: CryptoAsset = {
      ...resource,
      location: {
        kind: "resource",
        pluginId: "p",
        accountId: "a",
        resourceTypeId: "t",
        resourceId: "r",
        field: "keyAlgorithm",
        displayName: "renamed",
      },
    };
    expect(cryptoAssetKey(renamed)).toBe(cryptoAssetKey(resource));
    expect(cryptoAssetKey({ ...resource, algorithm: "ML-DSA-65" })).not.toBe(
      cryptoAssetKey(resource),
    );
    expect(
      cryptoAssetKey({
        ...endpoint,
        location: { kind: "endpoint", host: "api.test", port: 443, protocol: "tls" },
      }),
    ).toBe(cryptoAssetKey(endpoint));
    expect(cryptoAssetKeyParts(held)).toEqual([
      "held-key",
      "held-key",
      "infrastructure.field",
      "RSA",
      "certificate",
      "ssh-keys",
      "k1",
    ]);
  });
});

describe("diffIntroduced", () => {
  const head = `import { generateKeyPairSync, createECDH } from "node:crypto";\n`;
  const rsa = `generateKeyPairSync("rsa", { modulusLength: 2048 });\n`;

  it("returns only what the head adds", () => {
    const base = scan("a.ts", `${head}${rsa}`);
    const next = scan("a.ts", `${head}// a new comment\n\n${rsa}createECDH("prime256v1");\n`);
    expect(diffIntroduced(base, next).map((asset) => asset.ruleId)).toEqual([
      "js.node-crypto.create-ecdh",
    ]);
    expect(diffIntroduced(next, base)).toEqual([]);
    expect(diffIntroduced([], base)).toEqual(base);
  });

  it("counts a second identical call as introduced", () => {
    const base = scan("a.ts", `${head}${rsa}`);
    const next = scan("a.ts", `${head}${rsa}${rsa}`);
    const introduced = diffIntroduced(base, next);
    expect(introduced).toHaveLength(1);
    expect(introduced[0]!.detail.occurrence).toBe(2);
  });

  it("treats a renamed file as introducing its assets", () => {
    expect(
      diffIntroduced(scan("a.ts", `${head}${rsa}`), scan("b.ts", `${head}${rsa}`)),
    ).toHaveLength(1);
  });
});

describe("rule titles", () => {
  it("has one for every rule id", () => {
    for (const id of CRYPTO_SCAN_RULE_IDS) expect(cryptoRuleTitle(id), id).toMatch(/\S/);
    expect(cryptoRuleTitle("nope")).toBeUndefined();
  });
});
