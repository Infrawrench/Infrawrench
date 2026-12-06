import { describe, expect, it } from "vitest";
import {
  HTML_PREVIEW_THEME_GUIDE,
  HTML_PREVIEW_THEME_ID,
  HTML_PREVIEW_THEME_SHEET,
  HTML_PREVIEW_THEME_TOKENS,
  htmlPreviewTheme,
  withPreviewTheme,
} from "../preview-theme";

const SHEET = `<style id="${HTML_PREVIEW_THEME_ID}">${HTML_PREVIEW_THEME_SHEET}</style>`;

/**
 * The variables T3 Code gives a page shown with `html_render` (its
 * `packages/shared/src/htmlRender.ts` `htmlRenderTheme`), which a page
 * written for it uses. Every one has a value here, so that page reads the
 * same variables on a branch page.
 */
const T3_CODE_VARIABLES = [
  "--background",
  "--foreground",
  "--muted",
  "--muted-foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--secondary",
  "--secondary-foreground",
  "--border",
  "--input",
  "--ring",
  "--primary",
  "--primary-foreground",
  "--accent",
  "--accent-foreground",
  "--accent-surface",
  "--accent-surface-foreground",
  "--destructive",
  "--destructive-foreground",
  "--destructive-surface",
  "--warning",
  "--warning-foreground",
  "--warning-surface",
  "--success",
  "--success-foreground",
  "--info",
  "--info-foreground",
  "--code-background",
  "--code-foreground",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
  "--radius",
  "--font-sans",
  "--font-mono",
];

describe("the theme a preview is drawn with", () => {
  it("gives every variable T3 Code gives a page, in both schemes", () => {
    for (const scheme of ["light", "dark"] as const) {
      const theme = htmlPreviewTheme(scheme);
      expect(Object.keys(theme).sort(), scheme).toEqual([...T3_CODE_VARIABLES].sort());
      for (const [name, value] of Object.entries(theme)) {
        expect(value, `${scheme} ${name}`).not.toBe("");
      }
    }
    expect(htmlPreviewTheme("light")["--background"]).not.toBe(
      htmlPreviewTheme("dark")["--background"],
    );
  });

  it("names a token of the shared theme for every colour it restates", () => {
    for (const [variable, token] of Object.entries(HTML_PREVIEW_THEME_TOKENS)) {
      expect(token, variable).toMatch(/^--color-[a-z0-9-]+$/);
      expect(htmlPreviewTheme("light")[variable], variable).toMatch(/^#[0-9a-f]{6}$/);
      expect(htmlPreviewTheme("dark")[variable], variable).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("is a sheet for both schemes that sets the page's surface, text and font", () => {
    expect(HTML_PREVIEW_THEME_SHEET).toContain(":root{color-scheme:light;");
    expect(HTML_PREVIEW_THEME_SHEET).toContain(
      "@media (prefers-color-scheme: dark){:root{color-scheme:dark;",
    );
    expect(HTML_PREVIEW_THEME_SHEET).toContain("background:var(--background)");
    expect(HTML_PREVIEW_THEME_SHEET).toContain("color:var(--foreground)");
    expect(HTML_PREVIEW_THEME_SHEET).toContain("font-family:var(--font-sans)");
    // Nothing that could end the element it is written into, load anything or run anything.
    expect(HTML_PREVIEW_THEME_SHEET).not.toMatch(/<|url\(|@import|expression|javascript:|https?:/i);
  });

  it("tells an agent the names the sheet defines", () => {
    for (const name of ["--background", "--foreground", "--chart-1", "--font-mono", "--radius"]) {
      expect(HTML_PREVIEW_THEME_GUIDE).toContain(name);
    }
    expect(HTML_PREVIEW_THEME_GUIDE).toContain("html_render");
  });
});

describe("putting the theme in front of a document", () => {
  it("goes first in the head, after whatever the document starts with", () => {
    const cases: readonly [string, string][] = [
      [
        "<!doctype html><html><head><title>A</title></head><body>x</body></html>",
        `<!doctype html><html><head>${SHEET}<title>A</title></head><body>x</body></html>`,
      ],
      [
        '<!DOCTYPE html>\n<html lang="en" data-x="a>b">\n  <head class=\'h\'>\n<style>p{}</style>',
        `<!DOCTYPE html>\n<html lang="en" data-x="a>b">\n  <head class='h'>${SHEET}\n<style>p{}</style>`,
      ],
      ["<!doctype html><title>A</title><p>x", `<!doctype html>${SHEET}<title>A</title><p>x`],
      ["<html><body><p>x</p></body></html>", `<html>${SHEET}<body><p>x</p></body></html>`],
      ["<head><style>p{}</style></head>x", `<head>${SHEET}<style>p{}</style></head>x`],
      [
        "<!-- made by an agent -->\n<!doctype html>\n<!-- a -->\n<html>",
        `<!-- made by an agent -->\n<!doctype html>\n<!-- a -->\n<html>${SHEET}`,
      ],
      ["﻿<!doctype html><p>x", `﻿<!doctype html>${SHEET}<p>x`],
    ];
    for (const [document, themed] of cases) expect(withPreviewTheme(document)).toBe(themed);
  });

  it("gives a fragment a doctype, so it is laid out by the standard rules", () => {
    expect(withPreviewTheme("<h1>Billing</h1>")).toBe(`<!doctype html>${SHEET}<h1>Billing</h1>`);
    expect(withPreviewTheme("  <div>x</div>")).toBe(`<!doctype html>${SHEET}  <div>x</div>`);
    expect(withPreviewTheme("")).toBe(`<!doctype html>${SHEET}`);
    expect(withPreviewTheme("﻿plain")).toBe(`﻿<!doctype html>${SHEET}plain`);
  });

  it("reads only what a document starts with, never a tag further in", () => {
    // A `<head>` in a script, a comment or the body is the document's own text.
    const inScript = '<!doctype html><script>var s = "<head>";</script><p>x';
    expect(withPreviewTheme(inScript)).toBe(
      `<!doctype html>${SHEET}<script>var s = "<head>";</script><p>x`,
    );
    const inComment = "<!doctype html><!-- <html><head> --><p>x";
    expect(withPreviewTheme(inComment)).toBe(`<!doctype html>${SHEET}<!-- <html><head> --><p>x`);
    const later = "<p>before</p><html><head></head>";
    expect(withPreviewTheme(later)).toBe(`<!doctype html>${SHEET}${later}`);
    // A tag whose name only starts the same is not the tag.
    expect(withPreviewTheme("<header>x</header>")).toBe(
      `<!doctype html>${SHEET}<header>x</header>`,
    );
    expect(withPreviewTheme("<html5-thing>x")).toBe(`<!doctype html>${SHEET}<html5-thing>x`);
  });

  it("adds exactly one element and leaves every byte of the document in order", () => {
    const documents = [
      "<!doctype html><html><head></head><body><style>:root{--background:red}</style></body></html>",
      "<p>x</p>",
      `<!doctype html>${"<p>line</p>\n".repeat(2000)}`,
    ];
    for (const document of documents) {
      const themed = withPreviewTheme(document);
      expect(themed.split(SHEET)).toHaveLength(2);
      expect(themed.replace(SHEET, "").replace(/^(﻿?)<!doctype html>/, "$1")).toBe(
        document.replace(/^(﻿?)<!doctype html>/, "$1"),
      );
    }
  });
});
