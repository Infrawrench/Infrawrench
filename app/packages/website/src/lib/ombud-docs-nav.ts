import { getCollection, type CollectionEntry } from "astro:content";

export interface OmbudDocsSection {
  slug: string;
  label: string;
  pages: Array<{
    slug: string;
    href: string;
    title: string;
    description?: string;
    sectionLabel: string;
    sectionSlug: string;
  }>;
}

const SECTION_ORDER = [
  "getting-started",
  "collaboration",
  "security-and-automation",
  "integrations",
];

const SECTION_LABELS: Record<string, string> = {
  "getting-started": "Getting started",
  collaboration: "Collaboration & agents",
  "security-and-automation": "Security & automation",
  integrations: "Integrations",
};

export const OMBUD_DOCS_HOST = "docs.ombud.io";
export const OMBUD_DOCS_ORIGIN = "https://docs.ombud.io";
export const INFRAWRENCH_ORIGIN = "https://infrawrench.com";

export function isOmbudDocsHost(url: URL): boolean {
  return url.hostname === OMBUD_DOCS_HOST;
}

export function ombudDocsBasePath(url: URL): string {
  return isOmbudDocsHost(url) ? "" : "/ombud/docs";
}

/**
 * Permanent redirects from the old `/docs/features/git-*` slugs to the
 * separate Ombud docs at `https://docs.ombud.io/<slug>` (or `/ombud/docs/<slug>` locally).
 */
export const LEGACY_OMBUD_DOC_SLUGS: Readonly<Record<string, string>> = {
  "features/git-getting-started": "getting-started/get-started",
  "features/git-home": "getting-started/home",
  "features/git-branches": "collaboration/branches",
  "features/git-agents": "collaboration/agents",
  "features/git-agents-and-mcp": "collaboration/agents-and-mcp",
  "features/git-chat": "collaboration/chat",
  "features/git-secret-files": "security-and-automation/secret-files",
  "features/git-hooks": "security-and-automation/hooks",
  "features/git-terraform": "security-and-automation/terraform",
  "features/git-github-sync": "integrations/github-sync",
  "features/git-mirrors": "integrations/mirrors",
};

function sectionLabel(slug: string): string {
  return SECTION_LABELS[slug] ?? slug.replace(/-/g, " ");
}

function entrySection(entry: CollectionEntry<"ombudDocs">): { section: string; leaf: string } {
  const parts = entry.id.split("/");
  if (parts.length < 2) return { section: "", leaf: parts[0] ?? entry.id };
  return { section: parts[0]!, leaf: parts.slice(1).join("/") };
}

export async function getOmbudDocsNav(basePath = "/ombud/docs"): Promise<OmbudDocsSection[]> {
  const prefix = basePath.replace(/\/+$/, "");
  const all = await getCollection("ombudDocs");
  const bySection = new Map<string, CollectionEntry<"ombudDocs">[]>();
  for (const entry of all) {
    const { section } = entrySection(entry);
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section)!.push(entry);
  }

  const sortedSections = [...bySection.keys()].sort((a, b) => {
    const ai = SECTION_ORDER.indexOf(a);
    const bi = SECTION_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a.localeCompare(b);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });

  return sortedSections.map((section) => {
    const label = sectionLabel(section);
    const pages = (bySection.get(section) ?? [])
      .slice()
      .sort((a, b) => {
        const ao = a.data.sidebar_order ?? 999;
        const bo = b.data.sidebar_order ?? 999;
        if (ao !== bo) return ao - bo;
        return a.data.title.localeCompare(b.data.title);
      })
      .map((entry) => ({
        slug: entry.id,
        href: `${prefix}/${entry.id}`,
        title: entry.data.title,
        description: entry.data.description,
        sectionLabel: label,
        sectionSlug: section,
      }));
    return { slug: section, label, pages };
  });
}
