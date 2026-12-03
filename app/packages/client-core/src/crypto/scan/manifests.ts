import type { CryptoFinding } from "./finding";
import { normalizeScanPath } from "./languages";

/**
 * Dependency manifests: a library that does public-key cryptography is in
 * the project. A signal, not a finding about any line of code: `possible`
 * confidence, usage `library`, priority 4 whatever the status.
 *
 * `algorithm` is what the library is for. A library that only does one thing
 * names it; one that does classical public-key work of several kinds is
 * `Classical public key`; one that also ships post-quantum algorithms is
 * `unknown`, because the manifest cannot say which of them the project uses.
 */

export type CryptoManifestKind =
  | "package-json"
  | "go-mod"
  | "requirements-txt"
  | "pyproject-toml"
  | "cargo-toml"
  | "pom-xml"
  | "gradle";

export const MANIFEST_RULES: Record<CryptoManifestKind, { id: string; title: string }> = {
  "package-json": { id: "manifest.package-json", title: "Cryptography library in package.json" },
  "go-mod": { id: "manifest.go-mod", title: "Cryptography library in go.mod" },
  "requirements-txt": {
    id: "manifest.requirements-txt",
    title: "Cryptography library in a requirements file",
  },
  "pyproject-toml": {
    id: "manifest.pyproject-toml",
    title: "Cryptography library in pyproject.toml",
  },
  "cargo-toml": { id: "manifest.cargo-toml", title: "Cryptography library in Cargo.toml" },
  "pom-xml": { id: "manifest.pom-xml", title: "Cryptography library in pom.xml" },
  gradle: { id: "manifest.gradle", title: "Cryptography library in a Gradle build file" },
};

type Ecosystem = "npm" | "go" | "pypi" | "cargo" | "maven";

const ECOSYSTEM: Record<CryptoManifestKind, Ecosystem> = {
  "package-json": "npm",
  "go-mod": "go",
  "requirements-txt": "pypi",
  "pyproject-toml": "pypi",
  "cargo-toml": "cargo",
  "pom-xml": "maven",
  gradle: "maven",
};

const CLASSICAL = "Classical public key";
const MIXED = "unknown";

/**
 * Package name to what it is for, per ecosystem. For Go a name is a module
 * path prefix; for Maven it is `group:artifact`, where an artifact ending in
 * `*` is a prefix.
 */
export const CRYPTO_LIBRARIES: Record<Ecosystem, Readonly<Record<string, string>>> = {
  npm: {
    "node-forge": CLASSICAL,
    "node-rsa": "RSA",
    jsrsasign: CLASSICAL,
    elliptic: "EC",
    secp256k1: "secp256k1",
    "@noble/curves": CLASSICAL,
    "@noble/secp256k1": "secp256k1",
    "@noble/ed25519": "Ed25519",
    tweetnacl: CLASSICAL,
    "libsodium-wrappers": CLASSICAL,
    jsonwebtoken: CLASSICAL,
    jose: MIXED,
    openpgp: MIXED,
    ssh2: CLASSICAL,
    "@noble/post-quantum": "ML-KEM",
    mlkem: "ML-KEM",
    "crystals-kyber": "ML-KEM",
  },
  go: {
    "golang.org/x/crypto": MIXED,
    "github.com/golang-jwt/jwt": CLASSICAL,
    "github.com/go-jose/go-jose": CLASSICAL,
    "github.com/lestrrat-go/jwx": CLASSICAL,
    "github.com/cloudflare/circl": MIXED,
    "github.com/open-quantum-safe/liboqs-go": "ML-KEM",
    "filippo.io/mlkem768": "ML-KEM-768",
    "filippo.io/edwards25519": "Ed25519",
  },
  pypi: {
    cryptography: MIXED,
    pyopenssl: MIXED,
    pycryptodome: CLASSICAL,
    pycryptodomex: CLASSICAL,
    paramiko: CLASSICAL,
    ecdsa: "ECDSA",
    rsa: "RSA",
    pyjwt: CLASSICAL,
    "python-jose": CLASSICAL,
    pynacl: CLASSICAL,
    "liboqs-python": "ML-KEM",
    pqcrypto: "ML-KEM",
  },
  cargo: {
    rsa: "RSA",
    p256: "P-256",
    p384: "P-384",
    p521: "P-521",
    k256: "secp256k1",
    ecdsa: "ECDSA",
    "ed25519-dalek": "Ed25519",
    "x25519-dalek": "X25519",
    "curve25519-dalek": "X25519",
    ring: CLASSICAL,
    jsonwebtoken: CLASSICAL,
    rustls: MIXED,
    "aws-lc-rs": MIXED,
    openssl: MIXED,
    "rustls-post-quantum": "X25519MLKEM768",
    "ml-kem": "ML-KEM",
    "ml-dsa": "ML-DSA",
    "slh-dsa": "SLH-DSA",
    pqcrypto: "ML-KEM",
    oqs: "ML-KEM",
  },
  maven: {
    "org.bouncycastle:bc*": MIXED,
    "io.jsonwebtoken:jjwt*": CLASSICAL,
    "com.nimbusds:nimbus-jose-jwt": CLASSICAL,
    "com.auth0:java-jwt": CLASSICAL,
    "org.openquantumsafe:liboqs-java": "ML-KEM",
  },
};

/** Which manifest a path is, by its file name. */
export function manifestKind(path: string): CryptoManifestKind | undefined {
  const name = normalizeScanPath(path).split("/").pop() ?? "";
  if (name === "package.json") return "package-json";
  if (name === "go.mod") return "go-mod";
  if (name === "pyproject.toml") return "pyproject-toml";
  if (name === "Cargo.toml") return "cargo-toml";
  if (name === "pom.xml") return "pom-xml";
  if (name === "build.gradle" || name === "build.gradle.kts") return "gradle";
  if (/^(?:requirements|constraints)[\w.-]*\.(?:txt|in)$/.test(name)) return "requirements-txt";
  return undefined;
}

/** PEP 503: case and `-`, `_`, `.` runs do not distinguish Python package names. */
function pypiName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

function mavenAlgorithm(group: string, artifact: string): string | undefined {
  for (const [key, algorithm] of Object.entries(CRYPTO_LIBRARIES.maven)) {
    const [keyGroup, keyArtifact] = key.split(":") as [string, string];
    if (keyGroup !== group) continue;
    if (
      keyArtifact.endsWith("*")
        ? artifact.startsWith(keyArtifact.slice(0, -1))
        : artifact === keyArtifact
    ) {
      return algorithm;
    }
  }
  return undefined;
}

function goAlgorithm(module: string): [string, string] | undefined {
  for (const [prefix, algorithm] of Object.entries(CRYPTO_LIBRARIES.go)) {
    if (module === prefix || module.startsWith(`${prefix}/`)) return [prefix, algorithm];
  }
  return undefined;
}

interface Dependency {
  offset: number;
  library: string;
  algorithm: string;
}

function each(re: RegExp, text: string, visit: (m: RegExpExecArray) => void): void {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) visit(m);
}

const PACKAGE_JSON_SECTION =
  /"(?:dependencies|devDependencies|optionalDependencies|peerDependencies)"[ \t\r\n]*:[ \t\r\n]*\{([^{}]{0,200000})\}/g;
const PACKAGE_JSON_ENTRY = /"((?:@[\w.-]+\/)?[\w.-]+)"[ \t\r\n]*:/g;
const GO_REQUIRE = /(?:^|\n)[ \t]*(?:require[ \t]+)?([\w.-]+(?:\/[\w.~-]+)+)[ \t]+v\d/g;
const REQUIREMENT =
  /(?:^|\n)[ \t]*([A-Za-z0-9][A-Za-z0-9._-]*)[ \t]*(?:\[[^\]\n]{0,200}\])?[ \t]*(?=[=<>!~;@\r\n]|$)/g;
const PYPROJECT_STRING =
  /["']([A-Za-z0-9][A-Za-z0-9._-]*)[ \t]*(?:\[[^\]\n"']{0,200}\])?[ \t]*(?:[=<>!~;@][^"'\n]{0,200})?["']/g;
const TOML_KEY = /(?:^|\n)[ \t]*([A-Za-z0-9][A-Za-z0-9._-]*)[ \t]*=/g;
const CARGO_TABLE = /(?:^|\n)[ \t]*\[(?:[\w.-]+\.)?(?:dev-|build-)?dependencies\.([\w-]+)\]/g;
const POM_DEPENDENCY =
  /<groupId>[ \t\r\n]*([\w.-]+)[ \t\r\n]*<\/groupId>[ \t\r\n]*<artifactId>[ \t\r\n]*([\w.-]+)[ \t\r\n]*<\/artifactId>/g;
const GRADLE_COORDINATE = /["']([\w.-]+):([\w.-]+)(?::[^"'\n]{0,100})?["']/g;

function dependencies(kind: CryptoManifestKind, masked: string): Dependency[] {
  const out: Dependency[] = [];
  const table = CRYPTO_LIBRARIES[ECOSYSTEM[kind]];
  const add = (offset: number, library: string, algorithm: string | undefined) => {
    if (algorithm !== undefined) out.push({ offset, library, algorithm });
  };
  const own = (name: string) =>
    Object.prototype.hasOwnProperty.call(table, name) ? table[name] : undefined;

  switch (kind) {
    case "package-json":
      each(PACKAGE_JSON_SECTION, masked, (section) => {
        const base = section.index + section[0].indexOf("{") + 1;
        each(PACKAGE_JSON_ENTRY, section[1]!, (m) => add(base + m.index, m[1]!, own(m[1]!)));
      });
      break;
    case "go-mod":
      each(GO_REQUIRE, masked, (m) => {
        const hit = goAlgorithm(m[1]!);
        if (hit) add(m.index + m[0].indexOf(m[1]!), hit[0], hit[1]);
      });
      break;
    case "requirements-txt":
      each(REQUIREMENT, masked, (m) => {
        const name = pypiName(m[1]!);
        add(m.index + m[0].indexOf(m[1]!), name, own(name));
      });
      break;
    case "pyproject-toml":
      each(PYPROJECT_STRING, masked, (m) => {
        const name = pypiName(m[1]!);
        add(m.index + 1, name, own(name));
      });
      each(TOML_KEY, masked, (m) => {
        const name = pypiName(m[1]!);
        add(m.index + m[0].indexOf(m[1]!), name, own(name));
      });
      break;
    case "cargo-toml":
      each(TOML_KEY, masked, (m) => add(m.index + m[0].indexOf(m[1]!), m[1]!, own(m[1]!)));
      each(CARGO_TABLE, masked, (m) => add(m.index + m[0].indexOf(m[1]!), m[1]!, own(m[1]!)));
      break;
    case "pom-xml":
      each(POM_DEPENDENCY, masked, (m) =>
        add(m.index, `${m[1]}:${m[2]}`, mavenAlgorithm(m[1]!, m[2]!)),
      );
      break;
    case "gradle":
      each(GRADLE_COORDINATE, masked, (m) =>
        add(m.index + 1, `${m[1]}:${m[2]}`, mavenAlgorithm(m[1]!, m[2]!)),
      );
      break;
  }
  return out;
}

/** Library signals from one manifest. One per library, at its first mention. */
export function scanManifest(masked: string, path: string): CryptoFinding[] {
  const kind = manifestKind(path);
  if (!kind) return [];
  const seen = new Set<string>();
  const findings: CryptoFinding[] = [];
  for (const dependency of dependencies(kind, masked).sort((a, b) => a.offset - b.offset)) {
    if (seen.has(dependency.library)) continue;
    seen.add(dependency.library);
    findings.push({
      offset: dependency.offset,
      ruleId: MANIFEST_RULES[kind].id,
      algorithm: dependency.algorithm,
      usage: "library",
      confidence: "possible",
      match: dependency.library,
      detail: { library: dependency.library },
    });
  }
  return findings;
}
