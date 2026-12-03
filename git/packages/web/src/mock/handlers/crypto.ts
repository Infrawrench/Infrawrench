/**
 * The Cryptography pages in the mock: one repository with an inventory, the
 * rest unscanned. Scan now finishes at once, dismissals are kept in memory,
 * and Assess with AI finishes at once with canned assessments.
 */
import type {
  CryptoAssessmentRun,
  CryptoAssessmentView,
  CryptoAssetView,
  CryptoCounts,
  CryptoDismissal,
  CryptoScan,
} from "@infrawrench/git-contract";
import { isTestScanPath } from "@infrawrench/git-contract";
import { defineMockHandlers, notFound, ok, paginate } from "../define";
import {
  type RepositoryRecord,
  accessTo,
  currentUser,
  findNamespace,
  findRepository,
  requireUser,
  visibleRepositories,
} from "../db";
import { daysAgo } from "../settings-data";

const COMMIT = "4f2a9c1e7b3d5a8f0c6e2b4d9a1f3c5e7b9d0a2c";

const asset = (
  key: string,
  path: string,
  line: number,
  fields: Partial<CryptoAssetView> & Pick<CryptoAssetView, "algorithm" | "usage" | "title">,
): Omit<CryptoAssetView, "dismissal"> => ({
  key,
  path,
  line,
  column: 1,
  keySize: null,
  curve: null,
  status: "vulnerable",
  priority: 2,
  confidence: "confirmed",
  ruleId: key,
  match: null,
  note: null,
  leakedPrivateKey: false,
  source: "static",
  assessment: null,
  ...fields,
});

const assessed = (
  verdict: string,
  summary: string,
  migrationStep: string | null,
  group: string,
): CryptoAssessmentView => ({
  source: "ai",
  verdict,
  summary,
  migrationStep,
  group,
  model: "claude-opus-5-5",
  at: daysAgo(1),
});

/** What the mock's model says, by asset key, once Assess with AI has been pressed. */
const ASSESSMENTS: Readonly<Record<string, CryptoAssessmentView>> = {
  ca1_tls_groups: assessed(
    "real",
    "Protects: TLS session keys for the public site. Needed for: years. Algorithm: set by configuration.\n\nThe curve list is the server's key exchange preference for every connection it terminates.",
    "Put X25519MLKEM768 first in ssl_ecdh_curve, keeping X25519 after it for clients that do not offer the hybrid.",
    "deploy/nginx.conf (X25519, key-exchange)",
  ),
  ca1_jwt_sign: assessed(
    "real",
    "Protects: session tokens. Needed for: hours to weeks. Algorithm: written into the code.\n\nThe key pair signs access tokens that expire within a day.",
    "Read the algorithm from configuration first, then move to ML-DSA once the token library offers it.",
    "services/auth/src/tokens.ts (RSA-2048, signature)",
  ),
  ca1_cert: assessed(
    "test",
    "Protects: nothing in production. Needed for: not known. Algorithm: not known.\n\nThe certificate is a fixture the deployment tests load.",
    null,
    "deploy/certs/internal-ca.pem (ECDSA P-256, certificate)",
  ),
};

const assessedRepositories = new Set<string>();

const SEEDED: ReadonlyArray<Omit<CryptoAssetView, "dismissal">> = [
  asset("ca1_tls_groups", "deploy/nginx.conf", 14, {
    algorithm: "X25519",
    usage: "key-exchange",
    priority: 1,
    title: "nginx key exchange groups",
    match: "ssl_ecdh_curve X25519:secp384r1;",
  }),
  asset("ca1_jwt_sign", "services/auth/src/tokens.ts", 42, {
    algorithm: "RSA",
    keySize: 2048,
    usage: "signature",
    priority: 3,
    title: "RSA key pair generated with node:crypto",
    match: 'generateKeyPairSync("rsa", { modulusLength: 2048 })',
  }),
  asset("ca1_cert", "deploy/certs/internal-ca.pem", 1, {
    algorithm: "ECDSA",
    curve: "P-256",
    usage: "certificate",
    title: "X.509 certificate",
  }),
  asset("ca1_test_key", "services/auth/src/__tests__/tokens.test.ts", 9, {
    algorithm: "EC",
    usage: "stored-key",
    title: "Private key committed in PEM",
    leakedPrivateKey: true,
  }),
  asset("ca1_go_tls", "services/edge/tls.go", 27, {
    algorithm: "X25519MLKEM768",
    usage: "key-exchange",
    status: "hybrid",
    priority: 4,
    title: "Go TLS curve preferences",
    match: "CurvePreferences: []tls.CurveID{tls.X25519MLKEM768, tls.X25519}",
  }),
  asset("ca1_dep", "services/auth/package.json", 18, {
    algorithm: "unknown",
    usage: "library",
    status: "unknown",
    priority: 4,
    confidence: "possible",
    title: "Cryptography library dependency",
    match: '"jose": "^6.0.0"',
  }),
];

const hasInventory = (repo: RepositoryRecord): boolean =>
  `${repo.owner.slug}/${repo.name}` === "acme/infra";

const dismissals = new Map<string, Map<string, CryptoDismissal>>();
const dismissedIn = (repo: RepositoryRecord): Map<string, CryptoDismissal> => {
  let found = dismissals.get(repo.id);
  if (!found) dismissals.set(repo.id, (found = new Map()));
  return found;
};

const scanOf = (repo: RepositoryRecord): CryptoScan | null =>
  hasInventory(repo)
    ? {
        id: `scan_${repo.id}`,
        commitOid: COMMIT,
        scannerVersion: "1",
        status: "done",
        trigger: "push",
        filesScanned: 214,
        assetsCount: SEEDED.length,
        capsHit: [],
        skippedCounts: { "excluded-directory": 2, lockfile: 3, unsupported: 41 },
        error: null,
        createdAt: daysAgo(1),
        finishedAt: daysAgo(1),
      }
    : null;

const assetsOf = (repo: RepositoryRecord): CryptoAssetView[] =>
  hasInventory(repo)
    ? SEEDED.map((each) => ({
        ...each,
        dismissal: dismissedIn(repo).get(each.key) ?? null,
        assessment: assessedRepositories.has(repo.id) ? (ASSESSMENTS[each.key] ?? null) : null,
      }))
    : [];

const assessmentRunOf = (repo: RepositoryRecord): CryptoAssessmentRun | null =>
  assessedRepositories.has(repo.id)
    ? {
        id: `assess_${repo.id}`,
        status: "done",
        trigger: "manual",
        groupsCount: Object.keys(ASSESSMENTS).length,
        assessedCount: Object.keys(ASSESSMENTS).length,
        groupsLeft: 0,
        model: "claude-opus-5-5",
        costMicros: 184_000,
        error: null,
        createdAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
      }
    : null;

const countsOf = (repo: RepositoryRecord): CryptoCounts => {
  const counts: {
    total: number;
    byStatus: Record<string, number>;
    byPriority: Record<string, number>;
  } = {
    total: 0,
    byStatus: { vulnerable: 0, hybrid: 0, pq: 0, "not-affected": 0, unknown: 0 },
    byPriority: { "1": 0, "2": 0, "3": 0, "4": 0 },
  };
  for (const each of assetsOf(repo)) {
    if (each.dismissal !== null) continue;
    counts.total++;
    counts.byStatus[each.status] = (counts.byStatus[each.status] ?? 0) + 1;
    counts.byPriority[String(each.priority)] = (counts.byPriority[String(each.priority)] ?? 0) + 1;
  }
  return counts;
};

const canWrite = (repo: RepositoryRecord): boolean => {
  const access = accessTo(repo);
  return currentUser() !== null && (access === "write" || access === "admin");
};

export default defineMockHandlers({
  crypto: {
    get: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      return {
        defaultBranch: repo.defaultBranch,
        scan: scanOf(repo),
        latestScan: null,
        counts: countsOf(repo),
        dismissedCount: dismissedIn(repo).size,
        timeline: {
          source: {
            name: "NIST IR 8547",
            title: "Transition to Post-Quantum Cryptography Standards",
            published: "2026-10-27",
            url: "https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf",
          },
          milestones: [
            {
              year: 2030,
              action: "deprecated",
              scope: "ECDSA, EdDSA and RSA signatures; Diffie-Hellman; RSA key establishment",
            },
            {
              year: 2035,
              action: "disallowed",
              scope: "ECDSA, EdDSA and RSA signatures; Diffie-Hellman; RSA key establishment",
            },
          ],
        },
        assessment: {
          available: true,
          unavailableReason: null,
          assessedCount: assessedRepositories.has(repo.id) ? Object.keys(ASSESSMENTS).length : 0,
          latestRun: assessmentRunOf(repo),
        },
        viewerCanWrite: canWrite(repo),
      };
    },
    assess: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      if (scanOf(repo) === null) throw notFound("The mock scans one repository");
      assessedRepositories.add(repo.id);
      return assessmentRunOf(repo)!;
    },
    listAssets: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      const view = query?.view ?? "open";
      return paginate(
        assetsOf(repo).filter(
          (each) =>
            (view === "all" || (view === "dismissed") === (each.dismissal !== null)) &&
            (query?.status === undefined || each.status === query.status) &&
            (query?.path === undefined || each.path.includes(query.path)) &&
            (query?.tests !== "hide" || !isTestScanPath(each.path)),
        ),
        query,
      );
    },
    cbom: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      return {
        bomFormat: "CycloneDX",
        specVersion: "1.7",
        components: assetsOf(repo)
          .filter((each) => each.dismissal === null)
          .map((each) => ({
            type: "cryptographic-asset",
            name: each.algorithm,
            evidence: { occurrences: [{ location: each.path, line: each.line }] },
          })),
      };
    },
    scan: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      const scan = scanOf(repo);
      if (scan === null) throw notFound("The mock scans one repository");
      return { ...scan, trigger: "manual" };
    },
    dismiss: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      if (!assetsOf(repo).some((each) => each.key === payload.assetKey)) {
        throw notFound("The inventory has no such asset");
      }
      dismissedIn(repo).set(payload.assetKey, {
        reason: payload.reason ?? "",
        by: requireUser(),
        at: new Date().toISOString(),
      });
      return ok;
    },
    restore: ({ params }) => {
      dismissedIn(findRepository(params.owner, params.repo)).delete(params.assetKey);
      return ok;
    },
  },
  cryptoLists: {
    listForNamespace: ({ params, query }) => {
      requireUser();
      const namespace = findNamespace(params.namespace);
      return paginate(
        visibleRepositories()
          .filter((repo) => repo.owner.slug === namespace.slug)
          .map((repo) => ({
            repository: {
              id: repo.id,
              owner: repo.owner.slug,
              name: repo.name,
              visibility: repo.visibility,
            },
            scan: scanOf(repo),
            counts: countsOf(repo),
            dismissedCount: dismissedIn(repo).size,
          })),
        query,
      );
    },
  },
});
