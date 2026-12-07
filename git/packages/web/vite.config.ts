import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";
// By its file, not the package: the contract ships as source, which a config cannot load, and this module imports nothing.
import { withPreviewTheme } from "../contract/src/preview-theme";

// The worker serves the built `dist/` as static assets and owns `/api` and
// the git transports; in development Vite proxies those to `wrangler dev`
// (git/README.md, "Local development").
// With `VITE_GIT_MOCK=1` the API never leaves the browser (`src/mock`).
/** `wrangler dev` (`node git/dev.mjs` starts both). */
const WORKER = "http://127.0.0.1:8787";

/** Contract `urls.ts` `parseHtmlPreviewPath`, restated: the contract ships as source, which a config cannot load. */
const HTML_PREVIEW_ROUTE = /^\/-\/previews\/[A-Za-z0-9_-]{1,64}\/([0-9a-f]{32}\.html)$/;

/** Worker `previews/store.ts`: what a document may do in its frame, still and with its scripts running. */
const PREVIEW_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
];

/**
 * The dev mock's HTML previews (`VITE_GIT_MOCK=1` only, and only while
 * serving): the mock answers the API in the browser, but a preview's frame
 * loads its document from `/-/previews/...` on this server, so the documents
 * the mock's branch pages name are files in `src/mock/fixtures/previews/`,
 * answered here the way the Worker answers a stored one. Whatever repository
 * the path names, since the mock's ids are made as it starts.
 */
function mockPreviews(): Plugin {
  return {
    name: "git-mock-previews",
    apply: "serve",
    configureServer(server) {
      // Before Vite's own middlewares, so before the proxy below.
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        const name = HTML_PREVIEW_ROUTE.exec(url.pathname)?.[1];
        if (name === undefined) return next();
        const plain = (status: number, body: string) => {
          response.statusCode = status;
          response.setHeader("content-type", "text/plain; charset=utf-8");
          response.setHeader("cache-control", "no-store");
          response.end(`${body}\n`);
        };
        if (request.method !== "GET" && request.method !== "HEAD") {
          return plain(405, "Method Not Allowed");
        }
        // `name` is 32 hex digits and `.html`: it cannot leave the folder.
        readFile(resolve(server.config.root, "src/mock/fixtures/previews", name), "utf8").then(
          (html) => {
            // Only into a frame of this site's own pages; anything else reads its source.
            const framed =
              request.headers["sec-fetch-dest"] === "iframe" &&
              request.headers["sec-fetch-site"] === "same-origin";
            const policy = !framed
              ? "default-src 'none'; sandbox; frame-ancestors 'none'"
              : url.search === "?run=1"
                ? [...PREVIEW_POLICY, "script-src 'unsafe-inline'", "sandbox allow-scripts"].join(
                    "; ",
                  )
                : [...PREVIEW_POLICY, "sandbox"].join("; ");
            response.statusCode = 200;
            response.setHeader(
              "content-type",
              framed ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
            );
            response.setHeader("cache-control", "no-store");
            response.setHeader("x-content-type-options", "nosniff");
            response.setHeader("content-security-policy", policy);
            response.setHeader("cross-origin-resource-policy", "same-origin");
            response.setHeader("referrer-policy", "no-referrer");
            // A frame gets the site's theme in front of the document, as the Worker gives it.
            response.end(
              request.method === "HEAD" ? undefined : framed ? withPreviewTheme(html) : html,
            );
          },
          () => plain(404, "Not Found"),
        );
      });
    },
  };
}

export default defineConfig({
  plugins: [
    TanStackRouterVite({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    ...(process.env.VITE_GIT_MOCK === "1" ? [mockPreviews()] : []),
  ],
  server: {
    port: 5174,
    proxy: {
      "/api": WORKER,
      "/auth": WORKER,
      // What the Worker's router calls the storage's routes (`http/router.ts`
      // `routeOf`): Git over HTTP, raw files, archives and the Terraform state
      // backend. Everything else under `/<owner>/<repo>` is a page of the UI.
      "^/[^/]+/[^/]+\\.git(/|$)": WORKER,
      "^/[^/]+/[^/]+/(raw|archive)/": WORKER,
      // Images from other sites (`images/proxy.ts`).
      "^/-/image(\\?|$)": WORKER,
      // An organisation's uploaded picture (contract `urls.ts` `avatarPath`, worker `images/avatar.ts`).
      "^/-/avatar/": WORKER,
      // Images and videos attached to text, and uploading them (contract `urls.ts` `uploadFilePath`,
      // `uploadPath`, worker `uploads/route.ts`). The upload is `/<owner>/<repo>/uploads?name=...`.
      "^/-/uploads/": WORKER,
      "^/[^/]+/[^/]+/uploads(\\?|$)": WORKER,
      // HTML previews, into a sandboxed frame on a branch page (contract `urls.ts` `htmlPreviewPath`,
      // worker `previews/route.ts`). With a query when the reader runs its scripts (`?run=1`).
      "^/-/previews/": WORKER,
      // Link preview images (contract `urls.ts` `ogImagePath`, worker `og/mount.ts`).
      "^/-/og/": WORKER,
      // A CI run's secret files, which the app reads at dispatch (contract `urls.ts`
      // `CI_SECRET_FILES_PATH`, worker `ci/secret-files.ts`), when `GIT_BASE_URL` is this server.
      "^/-/ci/secret-files(/list)?$": WORKER,
      // The forge's GitHub App's webhooks (contract `urls.ts` `GITHUB_WEBHOOK_PATH`,
      // worker `github/webhook.ts`). Its OAuth redirect is under `/auth`, above.
      "^/-/github/webhook$": WORKER,
      // A notification email's unsubscribe link (contract `urls.ts`
      // `NOTIFICATIONS_UNSUBSCRIBE_PATH`, worker `notifications/unsubscribe.ts`), with its token in the query.
      "^/-/notifications/unsubscribe(\\?|$)": WORKER,
      // Terraform writes and unlocks with a query (`state?ID=<lock>`), and Vite matches the URL with it.
      "^/[^/]+/[^/]+/terraform/[^/]+/state(/|\\?|$)": WORKER,
      // The MCP server, the authorization server its clients sign in through, and where
      // they find it (contract `urls.ts` `MCP_PATH`, `OAUTH_PATHS`, `WELL_KNOWN_PATHS`).
      // Patterns, not prefixes: `/mcp` as a prefix would also take a person called `mcpherson`.
      "^/mcp/?(\\?|$)": WORKER,
      "^/oauth/": WORKER,
      "^/\\.well-known/": WORKER,
    },
  },
  // Each Shiki grammar is its own lazy chunk, and the largest (C++) is about 800 kB.
  build: { outDir: "dist", sourcemap: true, chunkSizeWarningLimit: 900 },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});
