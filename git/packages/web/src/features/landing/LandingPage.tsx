/**
 * The signed-out home page of Ombud (ombud.io): shows a live, interactive
 * preview of a versioned branch page (version rail, preview carousel, agent
 * decisions/doubts, review findings and inter-version diff), followed by a
 * focused showcase for sandboxed CI, secret files and Terraform cost plans.
 */
import { useEffect, useRef, useState } from "react";
import { analyticsEnabled, openConsentPrompt } from "@infrawrench/analytics";
import { AppLink } from "../../components/AppLink";
import { Badge, type BadgeTone } from "../../components/Badge";
import { buttonClass } from "../../components/Button";
import { Icon } from "../../components/icons";
import { InfrawrenchMark, OmbudLogo } from "../../layout/SidebarShell";
import { paths } from "../../lib/paths";
import { imageSrc } from "../../lib/safe-url";
import { signInHref } from "../../lib/session";
import { MigrateModal } from "./MigrateModal";

const OMBUD_DOCS_URL = "https://docs.ombud.io";
const OMBUD_SKILL_URL = "https://docs.ombud.io/skills/infrawrench-git.md";
const INFRAWRENCH_URL = "https://infrawrench.com";
const PRODUCT_HUNT_URL =
  "https://www.producthunt.com/products/ombud?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-ombud";
const PRODUCT_HUNT_BADGE_LIGHT =
  "https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1351114&theme=light&t=1796809410530";
const PRODUCT_HUNT_BADGE_DARK =
  "https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1351114&theme=dark&t=1796809410530";

type AgentTabId = "claude" | "codex" | "cursor" | "skill";

interface AgentSnippet {
  readonly id: AgentTabId;
  readonly label: string;
  readonly hint: string;
  readonly command: string;
}

const AGENT_SNIPPETS: ReadonlyArray<AgentSnippet> = [
  {
    id: "claude",
    label: "Claude Code",
    hint: "Add the hosted MCP server, then run /mcp to sign in with OAuth",
    command: "claude mcp add --transport http infrawrench-git https://ombud.io/mcp",
  },
  {
    id: "codex",
    label: "Codex",
    hint: "Register the Ombud MCP server and sign in once",
    command:
      "codex mcp add infrawrench-git --url https://ombud.io/mcp && codex mcp login infrawrench-git",
  },
  {
    id: "cursor",
    label: "Cursor",
    hint: "Add to ~/.cursor/mcp.json or .cursor/mcp.json",
    command: '{"mcpServers":{"infrawrench-git":{"url":"https://ombud.io/mcp"}}}',
  },
  {
    id: "skill",
    label: "Skill",
    hint: "Paste into any coding agent or add to your repository skills",
    command: `Read ${OMBUD_SKILL_URL} and connect https://ombud.io/mcp`,
  },
];

type DiffLineKind = "ctx" | "add" | "del";

interface DemoDiffLine {
  readonly kind: DiffLineKind;
  readonly line: number;
  readonly text: string;
}

interface DemoVersion {
  readonly number: number;
  readonly age: string;
  readonly additions: number;
  readonly deletions: number;
  readonly badge?: { readonly tone: BadgeTone; readonly label: string; readonly check?: boolean };
  readonly rangeLabel: string;
  readonly diff: ReadonlyArray<DemoDiffLine>;
}

const DEMO_VERSIONS: ReadonlyArray<DemoVersion> = [
  {
    number: 1,
    age: "2h",
    additions: 18,
    deletions: 0,
    rangeLabel: "v1 · initial push",
    diff: [
      { kind: "ctx", line: 41, text: "  async updateRef(name: string, nextOid: string) {" },
      {
        kind: "add",
        line: 42,
        text: "+   const cur = this.sql.exec('SELECT oid FROM refs WHERE name = ?', name);",
      },
      {
        kind: "add",
        line: 43,
        text: "+   this.sql.exec('UPDATE refs SET oid = ? WHERE name = ?', nextOid, name);",
      },
      { kind: "ctx", line: 44, text: "  }" },
    ],
  },
  {
    number: 2,
    age: "1h",
    additions: 4,
    deletions: 1,
    badge: { tone: "warning", label: "Forced" },
    rangeLabel: "v1 to v2 · rebased cleanly",
    diff: [
      {
        kind: "ctx",
        line: 41,
        text: "  async updateRef(name: string, oldOid: string, nextOid: string) {",
      },
      {
        kind: "del",
        line: 42,
        text: "-   this.sql.exec('UPDATE refs SET oid = ? WHERE name = ?', nextOid, name);",
      },
      { kind: "add", line: 42, text: "+   if (cur !== oldOid) throw new RefConflictError(name);" },
      {
        kind: "add",
        line: 43,
        text: "+   this.sql.exec('UPDATE refs SET oid = ? WHERE name = ?', nextOid, name);",
      },
    ],
  },
  {
    number: 3,
    age: "14m",
    additions: 3,
    deletions: 0,
    badge: { tone: "neutral", label: "Reviewed", check: true },
    rangeLabel: "v2 to v3 · 1 finding open",
    diff: [
      { kind: "ctx", line: 42, text: "    if (cur !== oldOid) throw new RefConflictError(name);" },
      {
        kind: "add",
        line: 43,
        text: "+   const id = await crypto.subtle.digest('SHA-1', payload);",
      },
      { kind: "ctx", line: 44, text: "    return this.commitVersion(name, nextOid);" },
    ],
  },
  {
    number: 4,
    age: "2m",
    additions: 1,
    deletions: 1,
    badge: { tone: "notice", label: "New" },
    rangeLabel: "v3 to v4 (since last review)",
    diff: [
      { kind: "ctx", line: 42, text: "    if (cur !== oldOid) throw new RefConflictError(name);" },
      {
        kind: "del",
        line: 43,
        text: "-   const id = await crypto.subtle.digest('SHA-1', payload);",
      },
      { kind: "add", line: 43, text: "+   const id = sha1dc(payload);" },
      { kind: "ctx", line: 44, text: "    return this.commitVersion(name, nextOid);" },
    ],
  },
];

function BranchNotes({
  versionNumber,
  onSendToAgent,
}: {
  versionNumber: number;
  onSendToAgent: () => void;
}) {
  if (versionNumber === 1) {
    return (
      <div className="min-w-0 space-y-2.5">
        <div className="diff-note" data-kind="decision">
          <div className="flex gap-2.5 px-3 py-2.5 text-xs">
            <Icon name="gitFork" size={13} className="mt-0.5 shrink-0 text-notice" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold text-on-surface">Decision</span>
                <span className="font-mono text-[11px] text-on-surface-muted">
                  worker/src/repo/do/refs.ts, line 42
                </span>
              </p>
              <p className="leading-relaxed text-on-surface-secondary">
                Use compare-and-swap inside the repository Durable Object instead of a separate
                lock, so pushes and UI merges serialize in one SQLite transaction.
              </p>
            </div>
          </div>
        </div>

        <div className="diff-note" data-kind="doubt">
          <div className="flex gap-2.5 px-3 py-2.5 text-xs">
            <Icon name="alertCircle" size={13} className="mt-0.5 shrink-0 text-warning" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold text-on-surface">Doubt</span>
                <span className="font-mono text-[11px] text-on-surface-muted">
                  worker/src/repo/do/versions.ts
                </span>
              </p>
              <p className="leading-relaxed text-on-surface-secondary">
                Not sure whether hidden version refs under refs/infrawrench/versions/ should count
                toward whole-pack reachability after a force push.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (versionNumber === 2) {
    return (
      <div className="min-w-0 space-y-2.5">
        <div className="diff-note border-l-[3px] border-l-success">
          <div className="flex gap-2.5 px-3 py-2.5 text-xs">
            <Icon name="terminal" size={13} className="mt-0.5 shrink-0 text-success" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold text-on-surface">Evidence</span>
                <span className="font-mono text-[11px] text-on-surface-muted">
                  worker/test/refs.test.ts
                </span>
              </p>
              <p className="leading-relaxed text-on-surface-secondary">
                Added expectedOid guard and ran concurrent ref updates after rebasing onto main.
              </p>
              <div className="overflow-hidden rounded border border-border bg-surface">
                <div className="flex items-center gap-2 bg-surface-inset px-2 py-1 font-mono text-[11px]">
                  <span aria-hidden="true" className="select-none text-on-surface-faint">
                    $
                  </span>
                  <code className="min-w-0 flex-1 truncate text-on-surface">
                    pnpm test refs.test.ts
                  </code>
                  <Badge tone="success">exit 0</Badge>
                </div>
                <pre className="m-0 px-2 py-1.5 font-mono text-[11px] leading-4 text-on-surface-secondary">
                  32 parallel pushes · 0 lost writes · 14/14 passed
                </pre>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (versionNumber === 3) {
    return (
      <div className="min-w-0 space-y-2.5">
        <div className="diff-note">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs">
            <Icon name="chevronDown" size={12} className="text-on-surface-muted" />
            <Badge tone="danger">Must fix</Badge>
            <span className="font-medium text-on-surface">
              Use collision-detecting SHA-1 for object ids
            </span>
            <span className="text-on-surface-muted">static:crypto</span>
            <span className="font-mono text-[11px] text-on-surface-muted">refs.ts, line 43</span>
          </div>
          <div className="space-y-2 px-3 pb-3 pl-8 text-xs">
            <p className="leading-relaxed text-on-surface-secondary">
              WebCrypto SHA-1 is called on repository object payloads. Switch to core&apos;s sha1dc
              implementation so object ids match Git&apos;s collision guard.
            </p>
            <div>
              <button
                type="button"
                onClick={onSendToAgent}
                className={buttonClass("secondary", "sm")}
              >
                <Icon name="send" size={11} />
                Send to agent
              </button>
            </div>
          </div>
        </div>

        <div className="diff-note" data-kind="decision">
          <div className="flex gap-2.5 px-3 py-2.5 text-xs">
            <Icon name="gitFork" size={13} className="mt-0.5 shrink-0 text-notice" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold text-on-surface">Decision</span>
                <span className="font-mono text-[11px] text-on-surface-muted">
                  worker/src/repo/do/refs.ts, line 43
                </span>
              </p>
              <p className="leading-relaxed text-on-surface-secondary">
                Compute the version object id inline before writing the hidden version ref so
                commits and version metadata land in the same transaction.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2.5">
      <div className="diff-note">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs">
          <Icon name="chevronDown" size={12} className="text-on-surface-muted" />
          <Badge tone="outline">Must fix</Badge>
          <span className="font-medium text-on-surface-muted">
            Use collision-detecting SHA-1 for object ids
          </span>
          <span className="flex-1" />
          <Badge tone="success">
            <Icon name="check" size={10} />
            Fixed in v4
          </Badge>
        </div>
      </div>

      <div className="diff-note" data-kind="decision">
        <div className="flex gap-2.5 px-3 py-2.5 text-xs">
          <Icon name="gitFork" size={13} className="mt-0.5 shrink-0 text-notice" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-semibold text-on-surface">Decision</span>
              <span className="font-mono text-[11px] text-on-surface-muted">
                worker/src/repo/do/refs.ts, line 43
              </span>
            </p>
            <p className="leading-relaxed text-on-surface-secondary">
              Replaced WebCrypto SHA-1 with sha1dc per review instruction; all 897 CI checks green
              in 9.1s.
            </p>
          </div>
        </div>
      </div>

      <div className="diff-note" data-kind="doubt">
        <div className="flex gap-2.5 px-3 py-2.5 text-xs">
          <Icon name="alertCircle" size={13} className="mt-0.5 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-semibold text-on-surface">Doubt</span>
              <span className="font-mono text-[11px] text-on-surface-muted">
                worker/src/repo/do/versions.ts
              </span>
            </p>
            <p className="leading-relaxed text-on-surface-secondary">
              Kept 30-day commit retention on merged version refs; confirm if fork branches need a
              shorter window.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const PREVIEW_SLIDES = [
  {
    kind: "html" as const,
    caption: "Rate-limit conflict state rendered in sandboxed HTML preview",
  },
  {
    kind: "image" as const,
    caption: "Push latency before and after RepoDO SQLite CAS",
  },
];

function HeroPreviewCarousel({ versionNumber }: { versionNumber: number }) {
  const [slideIndex, setSlideIndex] = useState(0);
  const [scriptsOn, setScriptsOn] = useState(false);
  const slide = PREVIEW_SLIDES[slideIndex]!;
  const total = PREVIEW_SLIDES.length;

  const step = (delta: number) => setSlideIndex((i) => (i + delta + total) % total);

  return (
    <div className="space-y-1.5" role="region" aria-roledescription="carousel" aria-label="Preview">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="text-[13px] font-semibold text-on-surface">Preview</span>
        <span className="text-[11px] text-on-surface-muted">from v{versionNumber}</span>
        <span className="ml-auto font-mono text-[11px] tabular-nums text-on-surface-muted">
          {slideIndex + 1} / {total}
        </span>
      </div>

      <div className="overflow-hidden rounded-md border border-border bg-surface-inset">
        <div className="flex h-[31px] items-center gap-2 border-b border-border bg-surface px-2.5 text-[11px] text-on-surface-muted">
          <span className="inline-flex items-center gap-1">
            <Icon name={slide.kind === "html" ? "code" : "image"} size={11} />
            {slide.kind === "html" ? "HTML" : "Image"}
          </span>
          {slide.kind === "html" ? (
            <button
              type="button"
              aria-pressed={scriptsOn}
              onClick={() => setScriptsOn((was) => !was)}
              className={`inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors ${
                scriptsOn
                  ? "border-border-strong bg-surface-sunken text-on-surface"
                  : "text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface"
              }`}
            >
              <Icon name="play" size={9} filled={scriptsOn} />
              {scriptsOn ? "Scripts on" : "Run scripts"}
            </button>
          ) : (
            <span className="text-[10.5px] text-on-surface-faint">Uploaded to repository</span>
          )}
        </div>

        {/* Fixed height so switching slides never resizes the box. */}
        <div className="relative flex h-[132px] items-center justify-center overflow-hidden bg-surface-raised px-10">
          <button
            type="button"
            aria-label="Previous preview"
            onClick={() => step(-1)}
            className="absolute top-1/2 left-2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-on-surface-secondary hover:border-border-strong hover:text-on-surface"
          >
            <Icon name="chevronLeft" size={12} />
          </button>

          {slide.kind === "html" ? (
            <div className="w-full max-w-[360px] rounded-md border border-border bg-surface px-3 py-2.5 text-[11.5px]">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="font-semibold text-on-surface">Concurrent push check</span>
                <Badge tone={scriptsOn ? "success" : "neutral"}>
                  {scriptsOn ? "32 / 32 serialized" : "Static view"}
                </Badge>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-inset">
                <div
                  className={`h-full transition-all duration-300 ${
                    scriptsOn ? "w-full bg-success" : "w-2/3 bg-on-surface-faint"
                  }`}
                />
              </div>
              <div className="mt-2 flex items-center justify-between font-mono text-[10.5px] text-on-surface-muted">
                <span>CAS retries: {scriptsOn ? "0" : "idle"}</span>
                <span>{scriptsOn ? "1.8 ms p99" : "scripts paused"}</span>
              </div>
            </div>
          ) : (
            <div className="flex w-full max-w-[360px] flex-col gap-2 font-mono text-[10.5px]">
              <div className="flex justify-between text-on-surface-muted">
                <span>Before (lock)</span>
                <span>14.2 ms</span>
              </div>
              <div
                className="h-2 w-full border border-border-strong"
                style={{
                  background:
                    "repeating-linear-gradient(-45deg, color-mix(in srgb, var(--color-on-surface) 16%, transparent) 0 2px, transparent 2px 6px)",
                }}
              />
              <div className="flex justify-between text-on-surface">
                <span>After (CAS)</span>
                <span>1.8 ms</span>
              </div>
              <div className="h-2 w-[16%] bg-on-surface" />
            </div>
          )}

          <button
            type="button"
            aria-label="Next preview"
            onClick={() => step(1)}
            className="absolute top-1/2 right-2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-on-surface-secondary hover:border-border-strong hover:text-on-surface"
          >
            <Icon name="chevronRight" size={12} />
          </button>
        </div>
      </div>

      <div className="flex h-[18px] items-center justify-between gap-2 text-[11px] text-on-surface-muted">
        <span className="min-w-0 truncate">{slide.caption}</span>
        <span className="inline-flex shrink-0 items-center gap-1">
          <Icon name="bot" size={11} />
          <span>claude-code</span>
        </span>
      </div>
    </div>
  );
}

function HeroBranchStage() {
  const [selectedIndex, setSelectedIndex] = useState(3);
  const current = DEMO_VERSIONS[selectedIndex] ?? DEMO_VERSIONS[3]!;

  return (
    <div
      className="mt-10 overflow-hidden rounded-xl border border-border bg-surface-inset"
      style={{
        backgroundImage:
          "linear-gradient(to right, color-mix(in srgb, var(--color-on-surface) 3.5%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--color-on-surface) 3.5%, transparent) 1px, transparent 1px)",
        backgroundSize: "48px 48px",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
        <div className="flex items-center gap-2 font-mono text-xs text-on-surface-muted">
          <span className="font-medium text-on-surface">feat/rate-limit-cas</span>
          <span>claude-code</span>
        </div>

        <nav aria-label="Branch versions" className="min-w-0 overflow-x-auto no-scrollbar">
          <ol className="flex items-center py-0.5">
            {DEMO_VERSIONS.map((version, index) => {
              const active = index === selectedIndex;
              return (
                <li key={version.number} className="flex shrink-0 items-center">
                  {index > 0 ? (
                    <span aria-hidden="true" className="h-px w-3 shrink-0 bg-border-strong" />
                  ) : null}
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    onClick={() => setSelectedIndex(index)}
                    className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-left text-[11.5px] whitespace-nowrap transition-colors ${
                      active
                        ? "border-on-surface bg-surface-raised"
                        : "border-border bg-surface hover:bg-surface-raised"
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold text-on-surface">
                      v{version.number}
                    </span>
                    {version.badge !== undefined ? (
                      <Badge tone={version.badge.tone}>
                        {version.badge.check ? <Icon name="check" size={10} /> : null}
                        {version.badge.label}
                      </Badge>
                    ) : null}
                    <span className="text-[11px] text-on-surface-muted">{version.age}</span>
                    <span className="inline-flex gap-1 font-mono text-[11px]">
                      <span className="text-success">+{version.additions}</span>
                      <span className="text-danger">-{version.deletions}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </div>

      <div className="grid items-start gap-5 p-5 lg:grid-cols-[1fr_1.04fr]">
        <BranchNotes versionNumber={current.number} onSendToAgent={() => setSelectedIndex(3)} />

        <div className="min-w-0 space-y-3.5">
          <HeroPreviewCarousel versionNumber={current.number} />

          <div className="code-surface overflow-hidden rounded-md border border-border bg-surface-inset">
            <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 font-mono text-[11px] text-on-surface-muted">
              <span className="truncate">worker/src/repo/do/refs.ts</span>
              <span className="shrink-0">{current.rangeLabel}</span>
            </div>
            <div className="overflow-x-auto py-2.5 font-mono text-[11.5px] leading-[1.75]">
              {current.diff.map((row, idx) => (
                <div
                  key={`${row.line}-${idx}`}
                  className={`flex gap-3 px-3.5 whitespace-pre ${
                    row.kind === "add"
                      ? "bg-success/10 text-success-strong"
                      : row.kind === "del"
                        ? "bg-danger/10 text-danger-strong"
                        : "text-on-surface-muted"
                  }`}
                >
                  <span className="w-5 shrink-0 text-right text-on-surface-faint select-none">
                    {row.line}
                  </span>
                  <span>{row.text}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type CiSubMode = "parallel" | "cached" | "cold";

function CiMatrixCanvas({ mode }: { mode: "parallel" | "cached" }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return;
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;

    const cols = 36;
    const rows = 14;
    const cells = Array.from({ length: cols * rows }, (_, i) => ({
      on: i % 11 === 0,
      ttl: 18 + (i % 37),
      heat: 0.14,
    }));

    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(canvas);

    let frame = 0;
    let tick = 0;

    const draw = () => {
      tick++;
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        ctx.clearRect(0, 0, rect.width, rect.height);
        const gap = 4;
        const size = Math.min(
          (rect.width - gap * (cols - 1)) / cols,
          (rect.height - gap * (rows - 1)) / rows,
        );
        const ox = (rect.width - (cols * size + (cols - 1) * gap)) / 2;
        const oy = (rect.height - (rows * size + (rows - 1) * gap)) / 2;

        if (mode === "parallel") {
          if (!reduced) {
            let active = 0;
            for (const cell of cells) {
              if (cell.on) {
                cell.ttl--;
                if (cell.ttl <= 0) {
                  cell.on = false;
                  cell.heat = 0.5;
                } else {
                  active++;
                }
              } else {
                cell.heat = Math.max(0.13, cell.heat * 0.96);
              }
            }
            while (active < 46) {
              const cell = cells[Math.floor(Math.random() * cells.length)]!;
              if (!cell.on) {
                cell.on = true;
                cell.ttl = 20 + Math.random() * 48;
                active++;
              }
            }
          }
          for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
              const cell = cells[y * cols + x]!;
              ctx.fillStyle = cell.on ? "#f4f4f5" : `rgba(244,244,245,${cell.heat.toFixed(2)})`;
              ctx.fillRect(ox + x * (size + gap), oy + y * (size + gap), size, size);
            }
          }
        } else {
          const wave = reduced ? cols * 0.55 : (tick * 0.55) % (cols + 14);
          for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
              const dist = Math.abs(x - wave);
              const alpha = dist < 2.2 ? 0.62 - dist * 0.16 : 0.2;
              ctx.fillStyle = `rgba(244,244,245,${alpha.toFixed(2)})`;
              ctx.fillRect(ox + x * (size + gap), oy + y * (size + gap), size, size);
            }
          }
        }
      }

      if (!reduced) {
        frame = window.requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [mode]);

  return (
    <canvas
      ref={canvasRef}
      aria-label="WebAssembly sandbox job runner grid"
      className="block h-[196px] w-full"
    />
  );
}

type HighlightTab = "ci" | "secrets" | "terraform";

const CI_MODES: ReadonlyArray<{
  readonly id: CiSubMode;
  readonly label: string;
  readonly stat: string;
  readonly unit: string;
  readonly copy: string;
}> = [
  {
    id: "parallel",
    label: "64 parallel",
    stat: "64",
    unit: "jobs",
    copy: "Each job runs in its own WebAssembly sandbox over an in-memory snapshot of the commit. Our 897-job pipeline re-checks in 9.1s when nothing changed.",
  },
  {
    id: "cached",
    label: "9.1s cached",
    stat: "9.1",
    unit: "s",
    copy: "890 of 897 jobs served directly from content-addressed task cache, with pre-receive WASI hooks catching formatting and syntax issues before a ref moves.",
  },
  {
    id: "cold",
    label: "5x cold run",
    stat: "5",
    unit: "x",
    copy: "Full cold run drops from 1,337 seconds to 262 seconds with nothing cached: one clone, one install, then 64 sandboxes in parallel on one runner.",
  },
];

function BuiltInShowcase() {
  const [tab, setTab] = useState<HighlightTab>("ci");
  const [ciMode, setCiMode] = useState<CiSubMode>("parallel");
  const [secretView, setSecretView] = useState<"git" | "reader">("git");

  const activeCi = CI_MODES.find((item) => item.id === ciMode) ?? CI_MODES[0]!;

  return (
    <section aria-labelledby="builtin-heading" className="border-t border-border py-16 md:py-20">
      <div className="mb-7 flex flex-wrap items-end justify-between gap-5">
        <div>
          <h2
            id="builtin-heading"
            className="text-2xl font-semibold tracking-tight text-on-surface sm:text-3xl md:text-4xl"
          >
            Built in, not bolted on.
          </h2>
          <p className="mt-2.5 max-w-xl text-sm leading-relaxed text-on-surface-muted sm:text-base">
            Sandboxed CI, encrypted secret files and locked Terraform state share one repository
            boundary.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Built-in capabilities"
          className="inline-flex gap-1 rounded-lg border border-border bg-surface p-1"
        >
          {(
            [
              ["ci", "Sandboxed CI"],
              ["secrets", "Secret files"],
              ["terraform", "Terraform plans"],
            ] as const
          ).map(([id, label]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors sm:text-[13px] ${
                  active
                    ? "bg-accent text-on-accent"
                    : "text-on-surface-muted hover:text-on-surface"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Dark cinema theater matching the promo video's monochrome visual language */}
      <div
        className="overflow-hidden rounded-xl border border-border bg-[#1b1b1e] text-[#f4f4f5]"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(255,255,255,0.025) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.025) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      >
        <div className="grid min-h-[300px] items-center gap-8 p-6 sm:p-9 lg:grid-cols-[0.82fr_1.28fr]">
          <div>
            {tab === "ci" ? (
              <>
                <div className="text-5xl leading-none font-semibold tracking-tight tabular-nums text-white sm:text-6xl">
                  {activeCi.stat}
                  <span className="ml-1.5 text-xl font-normal tracking-normal text-[#a1a1aa] sm:text-2xl">
                    {activeCi.unit}
                  </span>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-[#c0c0c7]">{activeCi.copy}</p>
                <div className="mt-5 flex flex-wrap gap-1.5">
                  {CI_MODES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setCiMode(item.id)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                        ciMode === item.id
                          ? "border-[#e4e4e7] bg-[#e4e4e7] font-medium text-[#18181b]"
                          : "border-[#4b4b52] text-[#c0c0c7] hover:border-[#62626a] hover:text-white"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </>
            ) : tab === "secrets" ? (
              <>
                <div className="text-4xl leading-none font-semibold tracking-tight text-white sm:text-5xl">
                  Encrypted
                  <span className="ml-2 text-xl font-normal tracking-normal text-[#a1a1aa] sm:text-2xl">
                    in Git
                  </span>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-[#c0c0c7]">
                  Commit .env and config files with{" "}
                  <code className="font-mono text-xs text-white">filter=iwsecret</code>. Everyone
                  sees what changed and when; only listed secret readers can decrypt, with every
                  reveal audited.
                </p>
              </>
            ) : (
              <>
                <div className="text-5xl leading-none font-semibold tracking-tight tabular-nums text-white sm:text-6xl">
                  +$14
                  <span className="ml-1.5 text-xl font-normal tracking-normal text-[#a1a1aa] sm:text-2xl">
                    /mo
                  </span>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-[#c0c0c7]">
                  Host locked Terraform state on your repository, see the monthly cost estimate by
                  resource on every branch plan, and apply on merge with your connected cloud
                  accounts.
                </p>
              </>
            )}
          </div>

          <div className="min-w-0">
            {tab === "ci" ? (
              ciMode === "cold" ? (
                <div className="space-y-6 py-3">
                  <div>
                    <div className="mb-2 flex justify-between font-mono text-[11.5px] text-[#a1a1aa]">
                      <span>BEFORE · GITHUB ACTIONS</span>
                      <strong className="font-medium text-[#f4f4f5]">1,337 s</strong>
                    </div>
                    <div
                      className="h-[18px] w-full border border-white/25"
                      style={{
                        background:
                          "repeating-linear-gradient(-45deg, rgba(255,255,255,0.14) 0 2px, transparent 2px 7px)",
                      }}
                    />
                  </div>
                  <div>
                    <div className="mb-2 flex justify-between font-mono text-[11.5px] text-[#a1a1aa]">
                      <span>AFTER · INFRAWRENCH CI</span>
                      <strong className="font-medium text-[#f4f4f5]">262 s</strong>
                    </div>
                    <div className="h-[18px] w-[20%] bg-[#f4f4f5]" />
                  </div>
                </div>
              ) : (
                <CiMatrixCanvas mode={ciMode} />
              )
            ) : tab === "secrets" ? (
              <div className="overflow-hidden rounded-lg border border-[#4b4b52] bg-black">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#4b4b52] bg-[#2b2b2f] px-3 py-2 font-mono text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="text-[#f4f4f5]">config/prod.env</span>
                    <span className="inline-flex items-center gap-1 rounded border border-[#4b4b52] px-1.5 py-px font-sans text-[11px] leading-4 font-medium whitespace-nowrap text-[#c0c0c7]">
                      <Icon name="lock" size={10} />
                      Secret file
                    </span>
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => setSecretView("git")}
                      className={`rounded border px-2 py-0.5 text-[10.5px] ${
                        secretView === "git"
                          ? "border-[#e4e4e7] bg-[#e4e4e7] font-medium text-[#18181b]"
                          : "border-[#4b4b52] text-[#c0c0c7] hover:text-white"
                      }`}
                    >
                      In Git
                    </button>
                    <button
                      type="button"
                      onClick={() => setSecretView("reader")}
                      className={`rounded border px-2 py-0.5 text-[10.5px] ${
                        secretView === "reader"
                          ? "border-[#e4e4e7] bg-[#e4e4e7] font-medium text-[#18181b]"
                          : "border-[#4b4b52] text-[#c0c0c7] hover:text-white"
                      }`}
                    >
                      Reader
                    </button>
                  </div>
                </div>
                <div className="space-y-1 px-4 py-3.5 font-mono text-xs leading-relaxed">
                  <div className="text-[#c0c0c7]">
                    <span className="text-[#8b8b96]">STRIPE_KEY=</span>
                    {secretView === "git" ? (
                      '"iwsecret:1:9f8a4c…e21b"'
                    ) : (
                      <span className="text-white">&quot;sk_live_51Nx9…k8Q2&quot;</span>
                    )}
                  </div>
                  <div className="text-[#c0c0c7]">
                    <span className="text-[#8b8b96]">DATABASE_URL=</span>
                    {secretView === "git" ? (
                      '"iwsecret:1:3d01ba…88f4"'
                    ) : (
                      <span className="text-white">&quot;postgres://prod-rw@neon…&quot;</span>
                    )}
                  </div>
                  <p className="pt-2 text-[11px] text-[#8b8b96]">
                    {secretView === "git"
                      ? "Committed HMAC-SHA256 skeleton · plaintext refused on push"
                      : "Decrypted via secretAccess · reveal recorded in audit log"}
                  </p>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[#4b4b52] bg-[#2b2b2f]">
                <table className="w-full border-collapse text-xs">
                  <caption className="sr-only">Monthly estimate by resource</caption>
                  <thead>
                    <tr className="border-b border-[#4b4b52] bg-[#242427] text-[11px] text-[#c0c0c7]">
                      <th scope="col" className="px-3 py-2 text-left font-medium">
                        Resource
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        Before
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        After
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        Change
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#4b4b52] font-mono text-[11.5px] text-[#e4e4e7]">
                    <tr>
                      <td className="px-3 py-2.5 text-white">aws_nat_gateway.eu_west</td>
                      <td className="px-3 py-2.5 text-right">$0.00</td>
                      <td className="px-3 py-2.5 text-right">$32.40</td>
                      <td className="px-3 py-2.5 text-right text-[#ffb3b3]">+$32.40</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2.5 text-white">aws_eks_node_group.workers</td>
                      <td className="px-3 py-2.5 text-right">$248.00</td>
                      <td className="px-3 py-2.5 text-right">$229.60</td>
                      <td className="px-3 py-2.5 text-right text-[#6ee7a0]">-$18.40</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2.5 text-[#c0c0c7]">Total monthly delta</td>
                      <td className="px-3 py-2.5 text-right">$412.00</td>
                      <td className="px-3 py-2.5 text-right">$426.00</td>
                      <td className="px-3 py-2.5 text-right text-[#ffb3b3]">+$14.00 / mo</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function AgentSkillCard() {
  const [activeTab, setActiveTab] = useState<AgentTabId>("claude");
  const [copied, setCopied] = useState(false);
  const current = AGENT_SNIPPETS.find((s) => s.id === activeTab) ?? AGENT_SNIPPETS[0]!;

  function handleCopy() {
    void navigator.clipboard?.writeText(current.command).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface text-left">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-on-surface">
          <Icon name="bot" size={13} className="text-on-surface-muted" />
          <span>Connect your coding agent</span>
        </span>
        <div role="tablist" aria-label="Agent setup" className="flex items-center gap-0.5">
          {AGENT_SNIPPETS.map((snippet) => {
            const selected = snippet.id === activeTab;
            return (
              <button
                key={snippet.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setActiveTab(snippet.id);
                  setCopied(false);
                }}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  selected
                    ? "bg-surface-raised text-on-surface ring-1 ring-border"
                    : "text-on-surface-muted hover:text-on-surface"
                }`}
              >
                {snippet.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 px-3.5 py-3">
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-on-surface">
          {current.command}
        </code>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : "Copy command"}
          className={buttonClass("primary", "sm", "shrink-0")}
        >
          <Icon name={copied ? "check" : "copy"} size={12} />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface-raised/60 px-3.5 py-2 text-[11px] text-on-surface-muted">
        <span>{current.hint}</span>
        <div className="flex items-center gap-3">
          <a
            href={OMBUD_SKILL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-on-surface-secondary hover:text-on-surface"
          >
            <span>SKILL.md</span>
            <Icon name="externalLink" size={11} />
          </a>
          <a
            href={`${OMBUD_DOCS_URL}/collaboration/agents-and-mcp`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-on-surface-secondary hover:text-on-surface"
          >
            <span>MCP guide</span>
            <Icon name="arrowRight" size={11} />
          </a>
        </div>
      </div>
    </div>
  );
}

export function LandingPage({ appUrl }: { appUrl: string }) {
  const [migrateOpen, setMigrateOpen] = useState(false);

  return (
    <div className="flex min-h-screen flex-col bg-surface-raised text-on-surface">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface-raised focus:px-3 focus:py-1.5 focus:text-xs"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-border bg-surface-raised/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1080px] items-center justify-between gap-4 px-5 md:px-6">
          <div className="flex items-center gap-2.5">
            <AppLink href={paths.home()} className="flex items-center gap-2.5 text-on-surface">
              <OmbudLogo size={24} />
              <span className="text-[15px] font-semibold tracking-tight">Ombud</span>
            </AppLink>
            <a
              href={INFRAWRENCH_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-on-surface-muted hover:text-on-surface sm:inline-flex"
            >
              <InfrawrenchMark size={11} />
              <span>by Infrawrench</span>
            </a>
          </div>

          <nav aria-label="Primary" className="flex items-center gap-5 text-[13.5px]">
            <AppLink
              href={paths.explore()}
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              Explore
            </AppLink>
            <a
              href={OMBUD_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden text-on-surface-muted hover:text-on-surface sm:inline"
            >
              Docs
            </a>
            <a
              href={INFRAWRENCH_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden text-on-surface-muted hover:text-on-surface md:inline"
            >
              Infrawrench
            </a>
            <a href={signInHref()} className={buttonClass("primary", "sm", "h-8 rounded-md px-3")}>
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-[1080px] flex-1 px-5 md:px-6">
        {/* Hero + interactive native branch page stage */}
        <section className="pt-14 pb-14 md:pt-20 md:pb-16">
          <div className="grid items-end gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-10">
            <h1 className="text-4xl leading-[1.04] font-semibold tracking-[-0.04em] text-on-surface sm:text-5xl md:text-[56px]">
              Source control for agentic teams
            </h1>
            <div>
              <p className="text-base leading-relaxed text-on-surface-muted">
                Every branch gets a versioned page where coding agents record decisions, evidence
                and doubts before you read a line of the diff.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <a
                  href={signInHref()}
                  className={buttonClass("primary", "md", "h-9.5 rounded-lg px-4 text-[13.5px]")}
                >
                  Sign in with Infrawrench
                </a>
                <button
                  type="button"
                  onClick={() => setMigrateOpen(true)}
                  className={buttonClass("secondary", "md", "h-9.5 rounded-lg px-4 text-[13.5px]")}
                >
                  <Icon name="bot" size={14} />
                  Migrate from GitHub
                </button>
                <AppLink
                  href={paths.explore()}
                  className={buttonClass("ghost", "md", "h-9.5 rounded-lg px-3.5 text-[13.5px]")}
                >
                  <Icon name="globe" size={14} />
                  Explore
                </AppLink>
              </div>
            </div>
          </div>

          <HeroBranchStage />
        </section>

        {/* Built in, not bolted on: Sandboxed CI, Secret files, Terraform plans */}
        <BuiltInShowcase />

        {/* MCP Connect + Free tier + Product Hunt */}
        <section
          aria-labelledby="connect-heading"
          className="grid items-center gap-9 border-t border-border py-14 md:py-16 lg:grid-cols-[0.95fr_1.05fr]"
        >
          <div>
            <h2
              id="connect-heading"
              className="text-2xl font-semibold tracking-tight text-on-surface sm:text-[26px]"
            >
              One MCP URL. Free to start.
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-on-surface-muted sm:text-[15px]">
              Unlimited public repositories, free organisations with 10 private repositories and 100
              vCPU-minutes/mo of CI, and two-way GitHub sync when you want to adopt Ombud gradually.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setMigrateOpen(true)}
                className={buttonClass("secondary", "sm")}
              >
                <Icon name="bot" size={13} />
                <span>Migrate from GitHub with an agent</span>
              </button>
            </div>
            <div className="mt-5">
              <a
                href={PRODUCT_HUNT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block rounded-[10px] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <picture>
                  <source
                    media="(prefers-color-scheme: dark)"
                    srcSet={imageSrc(PRODUCT_HUNT_BADGE_DARK) ?? undefined}
                  />
                  <img
                    src={imageSrc(PRODUCT_HUNT_BADGE_LIGHT) ?? undefined}
                    alt="Ombud - Source control for agentic teams | Product Hunt"
                    width={250}
                    height={54}
                    className="block h-[54px] w-[250px]"
                  />
                </picture>
              </a>
            </div>
          </div>

          <AgentSkillCard />
        </section>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-[1080px] flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-on-surface-muted md:px-6">
          <div className="flex items-center gap-2">
            <OmbudLogo size={18} />
            <span className="font-medium text-on-surface">Ombud by Infrawrench</span>
            <span aria-hidden="true">·</span>
            <span>© 2026 Infrawrench Services, Inc.</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <AppLink href={paths.explore()} className="hover:text-on-surface">
              Explore
            </AppLink>
            <a
              href={OMBUD_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-on-surface"
            >
              Docs
            </a>
            <a
              href={INFRAWRENCH_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-on-surface"
            >
              Infrawrench
            </a>
            <a
              href={appUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-on-surface"
            >
              Cloud app
            </a>
            <a
              href={`${INFRAWRENCH_URL}/privacy`}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-on-surface"
            >
              Privacy
            </a>
            {analyticsEnabled() ? (
              <button
                type="button"
                onClick={openConsentPrompt}
                className="cursor-pointer hover:text-on-surface"
              >
                Cookie preferences
              </button>
            ) : null}
            <a href={signInHref()} className="hover:text-on-surface">
              Sign in
            </a>
          </div>
        </div>
      </footer>

      <MigrateModal open={migrateOpen} onClose={() => setMigrateOpen(false)} />
    </div>
  );
}
