import { describe, expect, it, vi } from "vitest";
import type {
  CryptoNewClassicalSeverity,
  PrCheckChange,
  PrCheckCryptoSection,
  PrCheckReport,
} from "@infrawrench/client-core";

vi.mock("../../db/client.js", () => ({ db: {} }));

const { renderCheckOutput, renderComment, GITHUB_ANNOTATION_LIMIT } = await import("../render.js");
const { totalsOf } = await import("../analyze.js");
const {
  PR_CHECK_SECTIONS,
  renderSectionsComment,
  renderSectionsOutput,
  sectionsConclusion,
  sectionsTitle,
  sectionsWorthComment,
} = await import("../sections/index.js");
const { analyzeCryptoSection, cryptoAnnotationLevel, renderCryptoAnnotations, selectCryptoFiles } =
  await import("../sections/crypto.js");

const RSA_JS = `import { generateKeyPairSync } from "node:crypto";
export const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
`;
const EC_JS = `import { generateKeyPairSync } from "node:crypto";
export const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
`;
const PRIVATE_KEY = `-----BEGIN RSA PRIVATE KEY-----
${"QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n".repeat(4)}-----END RSA PRIVATE KEY-----
`;

function change(overrides: Partial<PrCheckChange>): PrCheckChange {
  return {
    address: "aws_instance.web",
    terraformType: "aws_instance",
    action: "update",
    path: "main.tf",
    line: 3,
    resourceId: null,
    displayName: null,
    pluginId: "aws",
    resourceTypeId: "ec2-instance",
    changedAttributes: ["instance_type"],
    count: 1,
    before: null,
    after: null,
    monthlyDelta: null,
    currency: null,
    unpricedReason: null,
    blastRadius: null,
    warnings: [],
    ...overrides,
  };
}

function report(changes: PrCheckChange[], crypto?: PrCheckCryptoSection): PrCheckReport {
  return {
    generatedAt: "2026-10-07T00:00:00.000Z",
    files:
      changes.length > 0
        ? [{ path: "main.tf", kind: "terraform", status: "modified", analysed: true, note: null }]
        : [],
    changes,
    totals: totalsOf(changes),
    blast: { touchedResources: 0, dependants: 0, highestSeverity: null },
    notes: [],
    truncated: false,
    ...(crypto ? { crypto } : {}),
  };
}

const links = {
  iacUrl: "https://app.example.com/org/o1/settings/pr-checks",
  resourceUrl: () => "https://app.example.com/r",
};
const repository = { costThreshold: 50, thresholdConclusion: "failure" as const };

const scan = (
  files: Array<{
    path: string;
    before: string | null;
    after: string | null;
    previousPath?: string;
  }>,
  severity: CryptoNewClassicalSeverity = "should-fix",
) => analyzeCryptoSection({ files, severity });

describe("the cost section is the check as it was", () => {
  const priced = report([
    change({
      monthlyDelta: 120,
      currency: "USD",
      warnings: [{ kind: "rightsizing", severity: "warning", message: "Bigger than recommended." }],
    }),
  ]);

  it("renders the same check output and comment when no other section has findings", () => {
    for (const r of [priced, report([]), report([change({ unpricedReason: "no rate" })])]) {
      expect(renderSectionsOutput(r, links)).toEqual(renderCheckOutput(r, links));
      for (const conclusion of ["success", "failure"] as const) {
        const settings = {
          costThreshold: conclusion === "failure" ? -1e9 : null,
          thresholdConclusion: "failure" as const,
        };
        // A report with nothing priced never crosses a threshold; compare like with like.
        const reached = sectionsConclusion(r, settings);
        expect(renderSectionsComment(r, settings, links, "abcdef1234")).toBe(
          renderComment(r, reached, links, "abcdef1234"),
        );
      }
    }
  });

  it("renders the same with the cryptography section on and nothing introduced", () => {
    const clean = scan([{ path: "src/a.js", before: RSA_JS, after: RSA_JS }]);
    expect(clean.introducedCount).toBe(0);
    const withSection = report(priced.changes, clean);
    expect(renderSectionsOutput(withSection, links)).toEqual(renderCheckOutput(priced, links));
    expect(sectionsConclusion(withSection, repository)).toBe("failure");
    expect(sectionsWorthComment(report([], clean))).toBe(false);
  });

  it("keeps the cost conclusion and the comment rule", () => {
    expect(sectionsConclusion(priced, repository)).toBe("failure");
    expect(sectionsConclusion(priced, { costThreshold: 500, thresholdConclusion: "failure" })).toBe(
      "success",
    );
    expect(sectionsConclusion(priced, null)).toBe("success");
    expect(sectionsWorthComment(priced)).toBe(true);
    expect(sectionsWorthComment(report([]))).toBe(false);
    expect(PR_CHECK_SECTIONS.map((s) => s.id)).toEqual(["cost", "crypto"]);
  });
});

describe("the cryptography section", () => {
  it("reports only what the pull request introduces", () => {
    const section = scan([
      // Already there: not this pull request's.
      { path: "src/old.js", before: RSA_JS, after: `${RSA_JS}\nexport const x = 1;\n` },
      // New file.
      { path: "src/new.js", before: null, after: EC_JS },
      // An existing file that gains a use.
      { path: "src/grows.js", before: RSA_JS, after: `${RSA_JS}${EC_JS.split("\n")[1]}\n` },
      // A removed file introduces nothing.
      { path: "src/gone.js", before: RSA_JS, after: null },
    ]);
    expect(section.introduced.map((f) => f.path).sort()).toEqual(["src/grows.js", "src/new.js"]);
    expect(section.introduced.every((f) => f.severity === "should-fix")).toBe(true);
    expect(section.introduced.every((f) => /^ca1_[0-9a-f]{40}$/.test(f.assetKey))).toBe(true);
    expect(section.filesScanned).toBe(3);
  });

  it("does not report code that only moved down the file, or a file that was only renamed", () => {
    const moved = scan([
      { path: "src/a.js", before: RSA_JS, after: `// a new header comment\n\n${RSA_JS}` },
      { path: "lib/b.js", previousPath: "src/b.js", before: RSA_JS, after: RSA_JS },
    ]);
    expect(moved.introduced).toEqual([]);
  });

  it("maps the organization's severity to GitHub's annotation levels", () => {
    expect(cryptoAnnotationLevel("note")).toBe("notice");
    expect(cryptoAnnotationLevel("should-fix")).toBe("warning");
    expect(cryptoAnnotationLevel("must-fix")).toBe("failure");
    for (const [severity, level] of [
      ["note", "notice"],
      ["should-fix", "warning"],
      ["must-fix", "failure"],
    ] as const) {
      const section = scan([{ path: "src/new.js", before: null, after: RSA_JS }], severity);
      const annotations = renderCryptoAnnotations(section);
      expect(annotations.length).toBeGreaterThan(0);
      expect(annotations[0]).toMatchObject({
        path: "src/new.js",
        start_line: 2,
        end_line: 2,
        annotation_level: level,
      });
      expect(annotations[0]!.message).toContain("quantum-vulnerable");
    }
  });

  it("fails the check only at must-fix, and says so in the comment", () => {
    const files = [{ path: "src/new.js", before: null, after: RSA_JS }];
    const should = report([], scan(files, "should-fix"));
    const must = report([], scan(files, "must-fix"));
    expect(sectionsConclusion(should, repository)).toBe("success");
    expect(sectionsConclusion(must, repository)).toBe("failure");
    expect(sectionsWorthComment(should)).toBe(true);
    const comment = renderSectionsComment(must, repository, links, "abcdef1234");
    expect(comment).toContain("<!-- infrawrench-pr-check -->");
    expect(comment).toContain("requires to be fixed");
    expect(comment).not.toContain("above this repository's threshold");
    expect(comment).toContain("### Cryptography");
    expect(comment).toContain("`src/new.js`");
  });

  it("reports a dependency signal as a note whatever the severity", () => {
    const section = scan(
      [
        {
          path: "package.json",
          before: '{ "dependencies": {} }',
          after: '{ "dependencies": { "node-forge": "^1.3.1" } }',
        },
      ],
      "must-fix",
    );
    expect(section.introduced.length).toBeGreaterThan(0);
    expect(section.introduced.every((f) => f.severity === "note")).toBe(true);
    expect(sectionsConclusion(report([], section), repository)).toBe("success");
  });

  it("reports a committed private key by type and place and quotes nothing of it", () => {
    const section = scan([{ path: "deploy/key.pem", before: null, after: PRIVATE_KEY }], "note");
    const [finding] = section.introduced;
    expect(finding).toMatchObject({
      path: "deploy/key.pem",
      line: 1,
      leakedPrivateKey: true,
      severity: "should-fix",
    });
    const rendered = JSON.stringify(renderSectionsOutput(report([], section), links));
    expect(rendered).toContain("private key");
    expect(rendered).not.toContain("QUJDREVGR0hJ");
    expect(JSON.stringify(section)).not.toContain("QUJDREVGR0hJ");
  });

  it("puts both sections in one title, one summary and one set of annotations", () => {
    const crypto = scan([{ path: "src/new.js", before: null, after: RSA_JS }]);
    const both = report([change({ monthlyDelta: 120, currency: "USD" })], crypto);
    const output = renderSectionsOutput(both, links);
    expect(output.title).toContain("/month");
    expect(output.title).toContain("new use");
    expect(output.summary.indexOf("Estimated monthly cost change")).toBeLessThan(
      output.summary.indexOf("### Cryptography"),
    );
    expect(output.annotations!.map((a) => a.path)).toEqual(["main.tf", "src/new.js"]);
    // No infrastructure in the pull request: the title is what was found, not "nothing".
    expect(sectionsTitle(report([], crypto))).toMatch(/^\d+ new uses? of classical cryptography$/);
    expect(sectionsTitle(report([]))).toBe("No infrastructure changes");
  });

  it("stays inside GitHub's annotation limit and leaves the later section a share", () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      change({ address: `aws_instance.w${i}`, line: i + 1, monthlyDelta: 5, currency: "USD" }),
    );
    const files = Array.from({ length: 30 }, (_, i) => ({
      path: `src/k${i}.js`,
      before: null,
      after: RSA_JS,
    }));
    const output = renderSectionsOutput(report(many, scan(files)), links);
    expect(output.annotations).toHaveLength(GITHUB_ANNOTATION_LIMIT);
    expect(output.annotations!.filter((a) => a.path.startsWith("src/")).length).toBe(20);
  });

  it("says what it did not read", () => {
    const listed = Array.from({ length: 130 }, (_, i) => ({
      filename: i === 0 ? "logo.png" : `src/k${i}.js`,
      status: i === 1 ? "removed" : "modified",
    }));
    const selected = selectCryptoFiles(listed);
    expect(selected.files).toHaveLength(100);
    expect(selected.unread).toEqual({ "file-cap": 28 });
    expect(selected.capsHit).toEqual(["file-count"]);

    const section = analyzeCryptoSection({
      files: [{ path: "src/big.js", before: null, after: "x".repeat(1_100_000) }],
      severity: "should-fix",
      unread: { ...selected.unread, unread: 1 },
      capsHit: [...selected.capsHit, "changes"],
    });
    expect(section.capsHit).toEqual(["changes", "file-count", "file-size"]);
    expect(section.skippedCounts).toEqual({ "file-cap": 28, unread: 1, "too-large": 1 });
    const summary = renderSectionsOutput(report([], section), links).summary;
    expect(summary).toContain("Not everything was read");
    expect(summary).toContain("1 changed file could not be read");
  });
});
