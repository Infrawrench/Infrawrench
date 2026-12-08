import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { appOrigin } from "../lib/markdown/home";
import { docMarkdownPath } from "../lib/markdown/docs";
import { getOmbudDocsNav, isOmbudDocsHost, OMBUD_DOCS_ORIGIN } from "../lib/ombud-docs-nav";
import { getBlogPosts } from "../lib/blog";
import { renderBlogGuidesMarkdown, renderBlogListMarkdown } from "../lib/markdown/blog";

/**
 * `/llms.txt`: the index an agent reads first.
 */
export const prerender = false;

const SECTION_ORDER = [
  "getting-started",
  "core-concepts",
  "features",
  "plugins",
  "team-and-billing",
];

function sectionOf(id: string): string {
  return id.includes("/") ? (id.split("/")[0] ?? "") : "";
}

export const GET: APIRoute = async ({ site, url }) => {
  const origin = site?.origin ?? "https://infrawrench.com";
  if (isOmbudDocsHost(url)) {
    const ombudSections = await getOmbudDocsNav("");
    const ombudDocs = ombudSections
      .map((section) => {
        const items = section.pages
          .map((page) => {
            const suffix = page.description ? `: ${page.description}` : "";
            return `- [${page.title}](${OMBUD_DOCS_ORIGIN}/${page.slug}.md)${suffix}`;
          })
          .join("\n");
        return `## ${section.label}\n\n${items}`;
      })
      .join("\n\n");

    const body = `# Ombud by Infrawrench (ombud.io)

> Git hosting built for teams and their coding agents: versioned branch pages,
> agent traces, push hooks, encrypted secret files, Terraform state, and
> Infrawrench CI.

Every documentation page on this site is available as markdown: send
\`Accept: text/markdown\`, or append \`.md\` to any path.

- [Ombud](https://ombud.io): the Git forge
- [MCP server](https://ombud.io/mcp): Streamable HTTP with OAuth
- [Agent skill](${OMBUD_DOCS_ORIGIN}/skills/infrawrench-git.md): complete agent instructions
- [Infrawrench platform docs](${origin}/docs)

${ombudDocs}
`;
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  const app = appOrigin(site);
  const [entries, ombudSections, posts, guides] = await Promise.all([
    getCollection("docs"),
    getOmbudDocsNav(""),
    getBlogPosts("post"),
    getBlogPosts("guide"),
  ]);

  const bySection = new Map<string, typeof entries>();
  for (const entry of entries) {
    const section = sectionOf(entry.id);
    const list = bySection.get(section) ?? [];
    list.push(entry);
    bySection.set(section, list);
  }

  const sections = [...bySection.keys()].sort((a, b) => {
    const ai = SECTION_ORDER.indexOf(a);
    const bi = SECTION_ORDER.indexOf(b);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.localeCompare(b);
  });

  const docs = sections
    .map((section) => {
      const heading = section
        ? section.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase())
        : "Overview";
      const items = (bySection.get(section) ?? [])
        .sort((a, b) => (a.data.sidebar_order ?? 99) - (b.data.sidebar_order ?? 99))
        .map((e) => {
          const suffix = e.data.description ? `: ${e.data.description}` : "";
          return `- [${e.data.title}](${origin}${docMarkdownPath(e.id)})${suffix}`;
        })
        .join("\n");
      return `## ${heading}\n\n${items}`;
    })
    .join("\n\n");

  const ombudDocs = ombudSections
    .map((section) => {
      const items = section.pages
        .map((page) => {
          const suffix = page.description ? `: ${page.description}` : "";
          return `- [${page.title}](${OMBUD_DOCS_ORIGIN}/${page.slug}.md)${suffix}`;
        })
        .join("\n");
      return `### ${section.label}\n\n${items}`;
    })
    .join("\n\n");

  const blog = posts.length ? renderBlogListMarkdown(posts, origin) : "No posts yet.";

  const body = `# Infrawrench

> One app for every cloud you use — AWS, GCP, Azure, Kubernetes and 45+ more.
> Browse resources, SSH in, query databases, watch costs, and create
> infrastructure from typed forms. Web, desktop and CLI.

Every page on this site is available as markdown: send \`Accept: text/markdown\`,
or append \`.md\` to any path.

## Sign yourself up

If you are an agent, you can register without a human creating an account
first, and without a credit card:

\`\`\`
curl -X POST ${app}/api/agent/identity -H 'Content-Type: application/json' -d '{}'
\`\`\`

This opens a trial workspace with every paid feature enabled. It is **deleted
24 hours after it is created** unless a person claims it, and its AI budget is
zero — bring your own model. Tell your user both things.

- [Agent instructions](${app}/auth.md): the full flow, with curl, written for agents
- [Agent authentication](${origin}/docs/features/agent-auth.md): the same thing explained for people
- [HTTP API](${app}/openapi.json): OpenAPI 3.1, nine generated SDKs
- [MCP server](${origin}/docs/features/mcp.md): hosted at \`${app}/api/mcp\`

## Start here

- [Home](${origin}/index.md): what Infrawrench is, and the provider list
- [Documentation](${origin}/docs): rendered HTML index

${docs}

## Ombud by Infrawrench (ombud.io)

Separate documentation for Ombud, Infrawrench's Git forge: ${OMBUD_DOCS_ORIGIN}

${ombudDocs}

## Blog

Newest first. Feed: ${origin}/blog/rss.xml

${blog}${renderBlogGuidesMarkdown(guides, origin)}
`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
};
