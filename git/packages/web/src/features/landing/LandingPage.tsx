/**
 * The signed-out home page of Ombud (ombud.io): introduces the forge, shows
 * how it pairs with Infrawrench, and gives visitors direct paths to sign in,
 * explore public repositories or read the Ombud docs.
 */
import { useState } from "react";
import { analyticsEnabled, openConsentPrompt } from "@infrawrench/analytics";
import { AppLink } from "../../components/AppLink";
import { buttonClass } from "../../components/Button";
import { Icon, type IconName } from "../../components/icons";
import { InfrawrenchMark, OmbudLogo } from "../../layout/SidebarShell";
import { paths } from "../../lib/paths";
import { imageSrc } from "../../lib/safe-url";
import { signInHref } from "../../lib/session";

const OMBUD_DOCS_URL = "https://docs.ombud.io";
const OMBUD_SKILL_URL = "https://docs.ombud.io/skills/infrawrench-git.md";
const INFRAWRENCH_URL = "https://infrawrench.com";
const PRODUCT_HUNT_URL =
  "https://www.producthunt.com/products/ombud?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-ombud";
const PRODUCT_HUNT_BADGE_LIGHT =
  "https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1351114&theme=light&t=1796809410530";
const PRODUCT_HUNT_BADGE_DARK =
  "https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1351114&theme=dark&t=1796809410530";

type AgentTabId = "skill" | "claude" | "codex" | "cursor";

interface AgentSnippet {
  readonly id: AgentTabId;
  readonly label: string;
  readonly hint: string;
  readonly command: string;
}

const AGENT_SNIPPETS: ReadonlyArray<AgentSnippet> = [
  {
    id: "skill",
    label: "Agent skill",
    hint: "Paste into any coding agent or add to your repository skills",
    command: `Read ${OMBUD_SKILL_URL} and connect https://ombud.io/mcp`,
  },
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
];

function AgentSkillCard() {
  const [activeTab, setActiveTab] = useState<AgentTabId>("skill");
  const [copied, setCopied] = useState(false);
  const current = AGENT_SNIPPETS.find((s) => s.id === activeTab) ?? AGENT_SNIPPETS[0]!;

  function handleCopy() {
    void navigator.clipboard?.writeText(current.command).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div className="mx-auto mt-8 max-w-3xl overflow-hidden rounded-xl border border-border bg-surface text-left shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <span className="inline-flex items-center gap-2 text-xs font-medium text-on-surface">
          <Icon name="bot" size={14} className="text-on-surface-muted" />
          <span>Give your coding agent the Ombud skill</span>
        </span>
        <div role="tablist" aria-label="Agent setup" className="flex items-center gap-1">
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
                    ? "bg-surface-raised text-on-surface shadow-2xs ring-1 ring-border"
                    : "text-on-surface-muted hover:text-on-surface"
                }`}
              >
                {snippet.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 px-4 py-3.5">
        <code className="min-w-0 flex-1 break-all font-mono text-xs text-on-surface sm:break-normal">
          {current.command}
        </code>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : "Copy command"}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface-raised px-2.5 py-1 text-[11px] font-medium text-on-surface-secondary hover:border-border-strong hover:text-on-surface"
        >
          <Icon name={copied ? "check" : "copy"} size={12} />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface-raised/60 px-4 py-2 text-[11px] text-on-surface-muted">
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

interface Capability {
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
  readonly href: string;
}

const CAPABILITIES: ReadonlyArray<Capability> = [
  {
    icon: "gitBranch",
    title: "Versioned branch pages",
    body: "Every push records a numbered version. Review only what changed since your last look, with screenshots and HTML previews right above the diff.",
    href: `${OMBUD_DOCS_URL}/collaboration/branches`,
  },
  {
    icon: "bot",
    title: "Built for coding agents",
    body: "Connect Claude Code, Codex, Cursor or T3 Code over MCP. Agents record asks, steps, decisions, evidence and doubts beside the code, and answer review feedback directly.",
    href: `${OMBUD_DOCS_URL}/collaboration/agents-and-mcp`,
  },
  {
    icon: "zap",
    title: "Sandboxed CI and push hooks",
    body: "Run fast pipelines from .infrawrench/ci/ on every push, and catch formatting or type issues in pre-receive hooks before bad commits land.",
    href: `${OMBUD_DOCS_URL}/security-and-automation/hooks`,
  },
  {
    icon: "boxes",
    title: "Terraform state and cost plans",
    body: "Host locked Terraform state on your repository, see monthly cost estimates on every branch plan and apply on merge with your connected cloud accounts.",
    href: `${OMBUD_DOCS_URL}/security-and-automation/terraform`,
  },
  {
    icon: "lock",
    title: "Encrypted secret files",
    body: "Commit .env and state files with filter=iwsecret. Plaintext never enters a Git object, everyone sees what changed, and only listed readers can decrypt.",
    href: `${OMBUD_DOCS_URL}/security-and-automation/secret-files`,
  },
  {
    icon: "refresh",
    title: "GitHub sync and push mirrors",
    body: "Keep a repository in step with GitHub both ways, including issues and pull requests, or mirror every branch and tag to another Git host.",
    href: `${OMBUD_DOCS_URL}/integrations/github-sync`,
  },
];

const TOGETHER_POINTS: ReadonlyArray<{
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
}> = [
  {
    icon: "shield",
    title: "One identity and role model",
    body: "Sign in with your Infrawrench account. Your organization roles (git:read, git:write, git:admin) govern repository access with no separate user directory.",
  },
  {
    icon: "cloud",
    title: "Cloud credentials lent to CI",
    body: "Lend connected AWS, GCP, Azure, Cloudflare or Kubernetes accounts to CI runs without pasting long-lived keys into repository secrets.",
  },
  {
    icon: "key",
    title: "Resources linked back to code",
    body: "Infrastructure managed from an Ombud repository shows which repository and directory own it right on the resource page in Infrawrench.",
  },
];

export function LandingPage({ appUrl }: { appUrl: string }) {
  return (
    <div className="flex min-h-screen flex-col bg-surface-raised text-on-surface">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface-raised focus:px-3 focus:py-1.5 focus:text-xs"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-border bg-surface-raised/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-5 md:px-8">
          <div className="flex items-center gap-2.5">
            <AppLink href={paths.home()} className="flex items-center gap-2.5 text-on-surface">
              <OmbudLogo size={26} />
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

          <nav aria-label="Primary" className="flex items-center gap-5 text-sm">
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
            <a href={signInHref()} className={buttonClass("primary", "sm")}>
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* Hero */}
        <section className="relative overflow-hidden border-b border-border">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 -top-24 mx-auto h-72 max-w-3xl rounded-full opacity-15 blur-3xl"
            style={{
              background: "linear-gradient(135deg, #047857 0%, #0d9488 50%, #34d399 100%)",
            }}
          />
          <div className="relative mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-24">
            <div className="mx-auto max-w-3xl text-center">
              <div className="mb-6 flex justify-center">
                <OmbudLogo size={64} />
              </div>
              <a
                href={INFRAWRENCH_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-on-surface-secondary hover:border-border-strong hover:text-on-surface"
              >
                <InfrawrenchMark size={12} />
                <span>Ombud by Infrawrench</span>
              </a>
              <h1 className="mt-5 text-4xl leading-[1.06] font-semibold tracking-tight text-on-surface sm:text-5xl md:text-6xl">
                Source control for agentic teams
              </h1>
              <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-on-surface-secondary sm:text-lg">
                Every branch gets a versioned page where coding agents record what they decided,
                checked and doubted before you read a line of the diff. Fast CI, Terraform state and
                secret files are built in.
              </p>
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <a href={signInHref()} className={buttonClass("primary", "md", "h-10 px-5")}>
                  Sign in with Infrawrench
                </a>
                <AppLink
                  href={paths.explore()}
                  className={buttonClass("secondary", "md", "h-10 px-5")}
                >
                  <Icon name="globe" size={15} />
                  Explore repositories
                </AppLink>
                <a
                  href={OMBUD_DOCS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClass("ghost", "md", "h-10 px-4")}
                >
                  <Icon name="book" size={15} />
                  Read the docs
                </a>
              </div>

              <div className="mt-6 flex justify-center">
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

              <AgentSkillCard />
            </div>
          </div>
        </section>

        {/* Capabilities */}
        <section aria-labelledby="capabilities-heading" className="border-b border-border">
          <div className="mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-20">
            <div className="max-w-2xl">
              <p className="font-mono text-xs uppercase tracking-wider text-on-surface-faint">
                What is in Ombud
              </p>
              <h2
                id="capabilities-heading"
                className="mt-2 text-2xl font-semibold tracking-tight text-on-surface sm:text-3xl"
              >
                Review what matters, ship without switching tools.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-on-surface-secondary sm:text-base">
                Ombud replaces pull request boilerplate with versioned branch pages, independent
                review agents and infrastructure-aware CI.
              </p>
            </div>

            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {CAPABILITIES.map((item) => (
                <a
                  key={item.title}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col rounded-xl border border-border bg-surface p-5 transition-colors hover:border-border-strong"
                >
                  <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-raised text-on-surface">
                    <Icon name={item.icon} size={17} />
                  </span>
                  <h3 className="mt-4 text-[15px] font-semibold text-on-surface">{item.title}</h3>
                  <p className="mt-2 flex-1 text-sm leading-relaxed text-on-surface-secondary">
                    {item.body}
                  </p>
                  <span className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-on-surface-muted group-hover:text-on-surface">
                    Read the guide
                    <Icon name="arrowRight" size={12} />
                  </span>
                </a>
              ))}
            </div>
          </div>
        </section>

        {/* Works together with Infrawrench */}
        <section aria-labelledby="together-heading" className="border-b border-border">
          <div className="mx-auto max-w-6xl px-5 py-16 md:px-8 md:py-20">
            <div className="grid gap-10 rounded-2xl border border-border bg-surface p-7 sm:p-10 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-5">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-on-surface-muted">
                  <OmbudLogo size={24} />
                  <span>+</span>
                  <span className="flex size-6 items-center justify-center rounded-md bg-gradient-to-tr from-pink-500 via-rose-500 to-orange-400 text-white">
                    <InfrawrenchMark size={15} />
                  </span>
                  <span>Ombud by Infrawrench</span>
                </div>
                <h2
                  id="together-heading"
                  className="mt-4 text-2xl font-semibold tracking-tight text-on-surface sm:text-3xl"
                >
                  Standalone Git hosting, wired into your cloud platform.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-on-surface-secondary sm:text-base">
                  Use Ombud on its own for personal and public repositories, or connect your
                  Infrawrench organization so code, CI pipelines and live cloud infrastructure share
                  one security boundary.
                </p>
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <a
                    href={appUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClass("primary", "md")}
                  >
                    Open Infrawrench Cloud
                    <Icon name="externalLink" size={13} />
                  </a>
                  <a
                    href={OMBUD_DOCS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClass("secondary", "md")}
                  >
                    Ombud docs
                  </a>
                </div>
              </div>

              <ul className="space-y-3 lg:col-span-7">
                {TOGETHER_POINTS.map((point) => (
                  <li
                    key={point.title}
                    className="flex gap-3.5 rounded-xl border border-border bg-surface-raised p-4"
                  >
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-on-surface">
                      <Icon name={point.icon} size={15} />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-on-surface">{point.title}</h3>
                      <p className="mt-1 text-sm leading-relaxed text-on-surface-secondary">
                        {point.body}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="mx-auto max-w-6xl px-5 py-16 text-center md:px-8 md:py-20">
          <h2 className="text-2xl font-semibold tracking-tight text-on-surface sm:text-3xl">
            Free for personal and open source work.
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-on-surface-secondary sm:text-base">
            Unlimited public repositories, 5 personal private repositories with 1 GiB of storage,
            and full organization workspaces included with Infrawrench Pro.
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <a href={signInHref()} className={buttonClass("primary", "md", "h-10 px-5")}>
              Get started on Ombud
            </a>
            <AppLink href={paths.explore()} className={buttonClass("secondary", "md", "h-10 px-5")}>
              Browse public repositories
            </AppLink>
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-on-surface-muted md:px-8">
          <div className="flex items-center gap-2">
            <OmbudLogo size={18} />
            <span className="font-medium text-on-surface">Ombud</span>
            <span>by Infrawrench</span>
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
    </div>
  );
}
