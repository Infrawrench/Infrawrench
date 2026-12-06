// @vitest-environment node
/**
 * An HTML preview is drawn with the site's colours restated in the contract
 * (`preview-theme.ts`), because the Worker that serves a document cannot read
 * a style sheet. This holds the restated values to the tokens they are named
 * after: the shared theme, with the forge's own borders over it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HTML_PREVIEW_THEME_TOKENS, htmlPreviewTheme } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const DARK = "@media (prefers-color-scheme: dark)";

/** Every `--color-*: #rrggbb` declaration in a piece of a style sheet, the last one winning. */
const tokens = (css: string): Record<string, string> =>
  Object.fromEntries(
    [...css.matchAll(/(--color-[a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)].map((match) => [
      match[1]!,
      match[2]!.toLowerCase(),
    ]),
  );

/** The site's tokens in each scheme, as a page of the forge has them. */
const siteTokens = (): Record<"light" | "dark", Record<string, string>> => {
  // The page's palette ends where the sidebar's own scope starts.
  const theme = read("../../../../../../../app/packages/ui/src/theme.css");
  const page = theme.slice(0, theme.indexOf("\n.surface-sidebar {"));
  expect(page.length).toBeGreaterThan(0);
  const split = page.indexOf(DARK);
  expect(split).toBeGreaterThan(0);
  const light = tokens(page.slice(0, split));
  const dark = { ...light, ...tokens(page.slice(split)) };
  // The forge's own sheet moves the dark borders, and nothing in the light scheme.
  const forge = read("../../../globals.css");
  const moved = tokens(forge);
  expect(Object.keys(moved).sort()).toEqual(["--color-border", "--color-border-strong"]);
  expect(forge.indexOf(DARK)).toBeLessThan(forge.indexOf("--color-border:"));
  return { light, dark: { ...dark, ...moved } };
};

describe("the theme an HTML preview is drawn with", () => {
  it("has the site's own colours, in both schemes", () => {
    const site = siteTokens();
    for (const scheme of ["light", "dark"] as const) {
      const preview = htmlPreviewTheme(scheme);
      for (const [variable, token] of Object.entries(HTML_PREVIEW_THEME_TOKENS)) {
        expect(site[scheme][token], `${token} is a token of the ${scheme} scheme`).toBeDefined();
        expect(preview[variable], `${scheme} ${variable} is ${token}`).toBe(site[scheme][token]);
      }
    }
  });

  it("stands on the surface the frame around it has", () => {
    // `Previews.tsx` gives the frame `bg-surface-raised`, so a document that is still loading is not a flash.
    expect(HTML_PREVIEW_THEME_TOKENS["--background"]).toBe("--color-surface-raised");
    expect(read("../Previews.tsx")).toContain('className="size-full border-0 bg-surface-raised"');
  });
});
