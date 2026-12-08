import type { APIRoute } from "astro";
import { getDocsNav } from "../lib/docs-nav";
import { getOmbudDocsNav, isOmbudDocsHost, OMBUD_DOCS_ORIGIN } from "../lib/ombud-docs-nav";
import { blogPostHref, getBlogPosts, isoPostDate } from "../lib/blog";
import { escapeXml } from "../lib/xml";
import { homeApps } from "../data/home";

export const prerender = false;

// Paths that resolve to a real page but shouldn't be advertised to crawlers.
const EXCLUDED = new Set(["/404", "/ombud/docs"]);

function staticPaths(): string[] {
  const paths: string[] = [];
  for (const file of Object.keys(import.meta.glob("./**/*.astro"))) {
    if (file.includes("[")) continue;
    const route = file
      .replace(/^\./, "")
      .replace(/\.astro$/, "")
      .replace(/\/index$/, "");
    const path = route === "" ? "/" : route;
    if (!EXCLUDED.has(path)) paths.push(path);
  }
  return paths.sort();
}

export const GET: APIRoute = async ({ site, url }) => {
  if (isOmbudDocsHost(url)) {
    const ombudSections = await getOmbudDocsNav("");
    const entries = ["/", ...ombudSections.flatMap((s) => s.pages.map((p) => p.href))];
    const urls = entries
      .map((path) => `  <url><loc>${escapeXml(new URL(path, OMBUD_DOCS_ORIGIN).href)}</loc></url>`)
      .join("\n");
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  if (!site) {
    throw new Error("`site` must be set in astro.config.mjs to build the sitemap");
  }

  const [sections, posts] = await Promise.all([getDocsNav(), getBlogPosts()]);
  const entries: { path: string; lastmod?: string }[] = [
    ...staticPaths().map((path) => ({ path })),
    ...homeApps.map((app) => ({ path: `/apps/${app.id}` })),
    ...sections.flatMap((s) => s.pages.map((p) => ({ path: p.href }))),
    ...posts.map((post) => ({ path: blogPostHref(post.id), lastmod: isoPostDate(post.data.date) })),
  ];

  const urls = entries
    .map(({ path, lastmod }) => {
      const loc = `<loc>${escapeXml(new URL(path, site).href)}</loc>`;
      return `  <url>${loc}${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
    })
    .join("\n");

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
};
