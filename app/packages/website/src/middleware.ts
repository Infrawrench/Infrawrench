/**
 * Content negotiation for the marketing site.
 *
 * A caller that asks for markdown more strongly than HTML gets markdown from
 * the same URL: the home page, every documentation page, all of it. In
 * practice that caller is an agent, and the point is that it should not have to
 * know a URL convention to read the site: it asks the way HTTP has always said
 * to ask, and the answer is prose.
 *
 * This is why the content pages render on demand rather than prerendering.
 * Astro serves prerendered pages as static assets, which never reach middleware
 * and therefore cannot inspect `Accept`: a static docs page can only ever
 * answer HTML. `lib/page-cache.ts` buys back what static serving gave away, and
 * carries the reason the cache key is shaped the way it is.
 *
 * The `.md` twins (`/index.md`, `/docs/<slug>.md`) are still served, and are
 * still what `/llms.txt` links to: not every client can set a header, and a URL
 * you can paste is worth keeping even once negotiation works.
 */
import type { MiddlewareHandler } from "astro";
import { getEntry } from "astro:content";
import { markdownHeaders, prefersMarkdown } from "./lib/content-negotiation";
import { renderHomeMarkdown } from "./lib/markdown/home";
import { renderDocMarkdown } from "./lib/markdown/docs";
import { renderBlogIndexMarkdown, renderBlogPostMarkdown } from "./lib/markdown/blog";
import { getBlogPost, getBlogPosts } from "./lib/blog";
import {
  isOmbudDocsHost,
  LEGACY_OMBUD_DOC_SLUGS,
  OMBUD_DOCS_HOST,
  OMBUD_DOCS_ORIGIN,
} from "./lib/ombud-docs-nav";
import { PAGE_CACHE_SECONDS, withPageCache } from "./lib/page-cache";

/** Paths that never negotiate: machine endpoints and their own formats. */
const EXCLUDED_PREFIXES = ["/api/", "/_astro/", "/_image", "/skills/"];
const EXCLUDED_EXACT = new Set([
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/blog/rss.xml",
  "/ombud.svg",
  "/ombud.png",
  "/icon.svg",
  "/icon.png",
]);

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

/** The markdown URL for a path, for the `Link: rel="alternate"` header. */
function alternateFor(pathname: string): string | null {
  if (pathname === "/") return "/index.md";
  if (pathname.startsWith("/docs/")) return `${pathname}.md`;
  if (pathname.startsWith("/ombud/docs/")) return `${pathname}.md`;
  if (pathname === "/blog" || pathname.startsWith("/blog/")) return `${pathname}.md`;
  return null;
}

/** Build the markdown body for a negotiable path, or null if there isn't one. */
async function renderMarkdown(pathname: string, site: URL | undefined): Promise<string | null> {
  if (pathname === "/") return renderHomeMarkdown(site);
  if (pathname.startsWith("/docs/")) {
    const slug = pathname.slice("/docs/".length);
    // `getEntry` returns undefined for an unknown slug, which is how a bad URL
    // falls through to the HTML route and its 404 rather than answering 200
    // with an empty document.
    const entry = await getEntry("docs", slug);
    return entry ? renderDocMarkdown(entry) : null;
  }
  if (pathname.startsWith("/ombud/docs/")) {
    const slug = pathname.slice("/ombud/docs/".length);
    const entry = await getEntry("ombudDocs", slug);
    return entry ? renderDocMarkdown(entry) : null;
  }
  if (pathname === "/blog") {
    return renderBlogIndexMarkdown(await getBlogPosts(), site?.origin ?? "https://infrawrench.com");
  }
  if (pathname.startsWith("/blog/")) {
    // Drafts are undefined here in production, so they 404 like a typo.
    const post = await getBlogPost(pathname.slice("/blog/".length));
    return post ? renderBlogPostMarkdown(post) : null;
  }
  return null;
}

export const onRequest: MiddlewareHandler = async (context, next) => {
  const locals = context.locals as unknown as Record<string, unknown>;
  if (locals["__ombudRewrite"]) {
    return next();
  }

  const pathname = context.url.pathname.replace(/\/+$/, "") || "/";
  const hostname = context.url.hostname.toLowerCase();

  // We do not serve www.docs.ombud.io; redirect to docs.ombud.io.
  if (hostname === `www.${OMBUD_DOCS_HOST}`) {
    return context.redirect(
      `${OMBUD_DOCS_ORIGIN}${context.url.pathname}${context.url.search}`,
      301,
    );
  }

  // Dedicated Ombud documentation domain (`docs.ombud.io`).
  if (isOmbudDocsHost(context.url)) {
    if (pathname === "/ombud/docs" || pathname.startsWith("/ombud/docs/")) {
      const stripped = pathname.slice("/ombud/docs".length) || "/";
      return context.redirect(`${stripped}${context.url.search}`, 301);
    }
    if (pathname.startsWith("/docs/features/git-")) {
      const isMd = pathname.endsWith(".md");
      const slug = pathname.slice("/docs/".length, isMd ? -3 : undefined);
      const target = LEGACY_OMBUD_DOC_SLUGS[slug];
      if (target) {
        return context.redirect(`/${target}${isMd ? ".md" : ""}`, 301);
      }
    }
    if (EXCLUDED_EXACT.has(pathname) || EXCLUDED_PREFIXES.some((p) => pathname.startsWith(p))) {
      return next();
    }
    if (pathname === "/") {
      locals["__ombudRewrite"] = true;
      return context.rewrite("/ombud/docs");
    }
    if (pathname.endsWith(".md")) {
      const slug = pathname.slice(1, -3);
      const entry = await getEntry("ombudDocs", slug);
      if (entry) {
        return new Response(renderDocMarkdown(entry), {
          status: 200,
          headers: markdownHeaders({
            "Cache-Control": `public, max-age=60, s-maxage=${PAGE_CACHE_SECONDS}`,
          }),
        });
      }
      locals["__ombudRewrite"] = true;
      return context.rewrite(`/ombud/docs${pathname}`);
    }
    const slug = pathname.slice(1);
    const wantsMarkdown = prefersMarkdown(context.request.headers.get("accept"));
    const cfContext = context.locals.cfContext;
    return withPageCache(context.url, wantsMarkdown, cfContext, async () => {
      if (wantsMarkdown) {
        const entry = await getEntry("ombudDocs", slug);
        if (entry) {
          return new Response(renderDocMarkdown(entry), {
            status: 200,
            headers: markdownHeaders({
              "Cache-Control": `public, max-age=60, s-maxage=${PAGE_CACHE_SECONDS}`,
              Link: `<${OMBUD_DOCS_ORIGIN}/${slug}.md>; rel="alternate"; type="text/markdown"`,
            }),
          });
        }
      }
      locals["__ombudRewrite"] = true;
      const response = await context.rewrite(`/ombud/docs/${slug}`);
      if (response.status === 200) {
        response.headers.append("Vary", "Accept");
        response.headers.append(
          "Link",
          `<${OMBUD_DOCS_ORIGIN}/${slug}.md>; rel="alternate"; type="text/markdown"`,
        );
        if (!response.headers.has("Cache-Control")) {
          response.headers.set(
            "Cache-Control",
            `public, max-age=60, s-maxage=${PAGE_CACHE_SECONDS}`,
          );
        }
      }
      return response;
    });
  }

  // Redirect old `/docs/features/git-*` URLs (HTML and `.md`) to the separate Ombud docs.
  if (pathname.startsWith("/docs/features/git-")) {
    const isMd = pathname.endsWith(".md");
    const slug = pathname.slice("/docs/".length, isMd ? -3 : undefined);
    const target = LEGACY_OMBUD_DOC_SLUGS[slug];
    if (target) {
      const dest = isLocalHost(hostname)
        ? `/ombud/docs/${target}${isMd ? ".md" : ""}`
        : `${OMBUD_DOCS_ORIGIN}/${target}${isMd ? ".md" : ""}`;
      return context.redirect(dest, 301);
    }
  }

  // In production on infrawrench.com, redirect `/ombud/docs` to the dedicated `docs.ombud.io` host.
  if (
    !isLocalHost(hostname) &&
    (pathname === "/ombud/docs" || pathname.startsWith("/ombud/docs/"))
  ) {
    const rest = pathname.slice("/ombud/docs".length) || "/";
    return context.redirect(`${OMBUD_DOCS_ORIGIN}${rest}${context.url.search}`, 301);
  }

  const excluded =
    EXCLUDED_EXACT.has(pathname) ||
    EXCLUDED_PREFIXES.some((p) => pathname.startsWith(p)) ||
    // The `.md` twins render themselves; negotiating on top would be a second
    // opinion about a URL that has already stated its format.
    pathname.endsWith(".md");
  if (excluded) return next();

  const alternate = alternateFor(pathname);
  const wantsMarkdown =
    alternate !== null && prefersMarkdown(context.request.headers.get("accept"));
  // `locals.cfContext`, as the `/api` routes already use: `locals.runtime.ctx`
  // was removed in Astro v6 and throws on access.
  const cfContext = context.locals.cfContext;

  return withPageCache(context.url, wantsMarkdown, cfContext, async () => {
    if (wantsMarkdown) {
      const body = await renderMarkdown(pathname, context.site);
      if (body !== null) {
        return new Response(body, {
          status: 200,
          headers: markdownHeaders({
            "Cache-Control": `public, max-age=60, s-maxage=${PAGE_CACHE_SECONDS}`,
            Link: `<${context.url.origin}${alternate}>; rel="alternate"; type="text/markdown"`,
          }),
        });
      }
      // No markdown for this path after all (unknown doc slug): fall through
      // so the HTML route can answer, which for a bad slug means its 404.
    }

    const response = await next();

    if (alternate && response.status === 200) {
      // `Vary` for the caches that honour it; the edge cache key does the same
      // job for the one that does not.
      response.headers.append("Vary", "Accept");
      response.headers.append(
        "Link",
        `<${context.url.origin}${alternate}>; rel="alternate"; type="text/markdown"`,
      );
      if (!response.headers.has("Cache-Control")) {
        response.headers.set("Cache-Control", `public, max-age=60, s-maxage=${PAGE_CACHE_SECONDS}`);
      }
    }
    return response;
  });
};
