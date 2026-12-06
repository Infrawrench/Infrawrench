/**
 * The theme an HTML preview is drawn with (`previews.ts`): a style sheet the
 * forge puts in front of every document it frames, so a page written with
 * theme variables and no colours of its own reads as part of the branch page
 * in either colour scheme.
 *
 * The names are the ones T3 Code hands a page shown with its `html_render`
 * tool (its `packages/shared/src/htmlRender.ts`), and the base rules are the
 * same in effect, so the page an agent already made and checked there can be
 * recorded here as it is. The values are this site's own, each one a token
 * of the shared theme (`HTML_PREVIEW_THEME_TOKENS`; the forge UI's test holds
 * the two together).
 *
 * It is a style sheet and nothing else: there is no script and no message
 * between the page and the frame. The site follows `prefers-color-scheme`
 * and so does a framed document, so the scheme needs no telling.
 *
 * This module imports nothing, so the dev server's config can load it too.
 */

/** The two colour schemes a document is drawn in. */
export type PreviewScheme = "light" | "dark";

/**
 * The variables that are a token of the shared theme (`app/packages/ui/src/theme.css`,
 * with the forge's own borders from `git/packages/web/src/globals.css`), by the token's name.
 */
export const HTML_PREVIEW_THEME_TOKENS = {
  "--background": "--color-surface-raised",
  "--foreground": "--color-on-surface",
  "--muted": "--color-surface",
  "--muted-foreground": "--color-on-surface-muted",
  "--card": "--color-surface-inset",
  "--card-foreground": "--color-on-surface",
  "--popover": "--color-surface-overlay",
  "--popover-foreground": "--color-on-surface",
  "--secondary": "--color-surface-sunken",
  "--secondary-foreground": "--color-on-surface",
  "--border": "--color-border",
  "--input": "--color-border-strong",
  "--ring": "--color-accent",
  "--primary": "--color-accent",
  "--primary-foreground": "--color-on-accent",
  "--accent": "--color-accent",
  "--accent-foreground": "--color-on-accent",
  "--accent-surface": "--color-accent-muted",
  "--accent-surface-foreground": "--color-accent-on-muted",
  "--destructive": "--color-danger",
  "--destructive-foreground": "--color-danger-strong",
  "--warning": "--color-warning",
  "--warning-foreground": "--color-warning-strong",
  "--success": "--color-success",
  "--success-foreground": "--color-success-strong",
  "--info": "--color-info",
  "--info-foreground": "--color-info-strong",
  "--code-foreground": "--color-on-surface",
  "--chart-1": "--color-series-1",
  "--chart-2": "--color-series-2",
  "--chart-3": "--color-series-3",
  "--chart-4": "--color-series-4",
  "--chart-5": "--color-series-5",
  "--chart-6": "--color-series-6",
} as const;

type TokenVariable = keyof typeof HTML_PREVIEW_THEME_TOKENS;

const LIGHT: Record<TokenVariable, string> = {
  "--background": "#f7f7f8",
  "--foreground": "#18181b",
  "--muted": "#e9e9eb",
  "--muted-foreground": "#52525a",
  "--card": "#f1f1f3",
  "--card-foreground": "#18181b",
  "--popover": "#e1e1e4",
  "--popover-foreground": "#18181b",
  "--secondary": "#d8d8dc",
  "--secondary-foreground": "#18181b",
  "--border": "#d4d4d8",
  "--input": "#bcbcc2",
  "--ring": "#27272a",
  "--primary": "#27272a",
  "--primary-foreground": "#ffffff",
  "--accent": "#27272a",
  "--accent-foreground": "#ffffff",
  "--accent-surface": "#dcdce0",
  "--accent-surface-foreground": "#18181b",
  "--destructive": "#a91818",
  "--destructive-foreground": "#8a1616",
  "--warning": "#7a4a00",
  "--warning-foreground": "#5f3900",
  "--success": "#0a5c36",
  "--success-foreground": "#08492b",
  "--info": "#3f3f46",
  "--info-foreground": "#27272a",
  "--code-foreground": "#18181b",
  "--chart-1": "#035a8a",
  "--chart-2": "#045c43",
  "--chart-3": "#7a4a00",
  "--chart-4": "#8f1a9b",
  "--chart-5": "#a81036",
  "--chart-6": "#0a5b70",
};

const DARK: Record<TokenVariable, string> = {
  "--background": "#36363b",
  "--foreground": "#f4f4f5",
  "--muted": "#2b2b2f",
  "--muted-foreground": "#c0c0c7",
  "--card": "#242427",
  "--card-foreground": "#f4f4f5",
  "--popover": "#404046",
  "--popover-foreground": "#f4f4f5",
  "--secondary": "#48484f",
  "--secondary-foreground": "#f4f4f5",
  "--border": "#4b4b52",
  "--input": "#62626a",
  "--ring": "#e4e4e7",
  "--primary": "#e4e4e7",
  "--primary-foreground": "#18181b",
  "--accent": "#e4e4e7",
  "--accent-foreground": "#18181b",
  "--accent-surface": "#4a4a51",
  "--accent-surface-foreground": "#f4f4f5",
  "--destructive": "#ffb3b3",
  "--destructive-foreground": "#fecaca",
  "--warning": "#fcd34d",
  "--warning-foreground": "#fde68a",
  "--success": "#6ee7a0",
  "--success-foreground": "#a7f3c4",
  "--info": "#d4d4d8",
  "--info-foreground": "#f4f4f5",
  "--code-foreground": "#f4f4f5",
  "--chart-1": "#7dd3fc",
  "--chart-2": "#5eead4",
  "--chart-3": "#fcd34d",
  "--chart-4": "#f5c2fd",
  "--chart-5": "#fdbcc6",
  "--chart-6": "#67e8f9",
};

/** A tinted surface for a status: a little of its colour on the page's own. */
const tint = (variable: string): string =>
  `color-mix(in srgb, var(${variable}) 12%, var(--background))`;

/** What is the same in both schemes, or made from the variables above. */
const SHARED: Record<string, string> = {
  "--destructive-surface": tint("--destructive"),
  "--warning-surface": tint("--warning"),
  "--radius": "0.375rem",
  "--font-sans": 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  // Named faces first: some engines give `ui-monospace` the proportional interface font.
  "--font-mono":
    '"SF Mono", SFMono-Regular, ui-monospace, Menlo, Consolas, "Liberation Mono", monospace',
};

/** Where code is shown: the card's surface in the light scheme, black in the dark one, as on the site. */
const CODE_BACKGROUND: Record<PreviewScheme, string> = { light: "#f1f1f3", dark: "#000000" };

/** Every variable a document is given, with its value in one scheme. */
export const htmlPreviewTheme = (scheme: PreviewScheme): Record<string, string> => ({
  ...(scheme === "light" ? LIGHT : DARK),
  "--code-background": CODE_BACKGROUND[scheme],
  ...SHARED,
});

const rootRule = (scheme: PreviewScheme, variables: Record<string, string>): string =>
  `:root{color-scheme:${scheme};${Object.entries(variables)
    .map(([name, value]) => `${name}:${value}`)
    .join(";")}}`;

/**
 * What every document starts from: the page's surface, text and font, an
 * 8px gutter a document can take away (`html{padding:0}`), and the
 * monospace font where code is. A document's own rules come after these and
 * win.
 */
const BASE_RULES =
  "html{box-sizing:border-box;padding:8px;background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}" +
  "body{margin:0}" +
  "code,kbd,pre,samp{font-family:var(--font-mono)}";

/** The id of the sheet's `<style>` element, so a document can find or remove it. */
export const HTML_PREVIEW_THEME_ID = "iw-theme";

/** The sheet: the light scheme's variables, the dark scheme's under its media query, and the base rules. */
export const HTML_PREVIEW_THEME_SHEET: string = (() => {
  const dark = Object.fromEntries(
    Object.entries(htmlPreviewTheme("dark")).filter(([name]) => !(name in SHARED)),
  );
  return `${rootRule("light", htmlPreviewTheme("light"))}@media (prefers-color-scheme: dark){${rootRule("dark", dark)}}${BASE_RULES}`;
})();

const THEME_ELEMENT = `<style id="${HTML_PREVIEW_THEME_ID}">${HTML_PREVIEW_THEME_SHEET}</style>`;

/** A tag's opening, with quoted attribute values that may hold `>`. */
const opening = (name: string): RegExp =>
  new RegExp(`^<${name}(?:\\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>`, "i");

const DOCTYPE = /^<!doctype[^>]*>/i;
const HTML_OPEN = opening("html");
const HEAD_OPEN = opening("head");
/** White space and comments, which may sit between the pieces a document starts with. */
const FILLER = /^(?:\s+|<!--[\s\S]*?-->)+/;

/**
 * A document with the theme's sheet as the first thing in its head, so the
 * document's own styles come after it and win.
 *
 * Only what a document starts with is read: its doctype, its `<html>` and
 * its `<head>`, in that order, with white space and comments between. The
 * sheet goes after the last of those found, where a parser puts a `<style>`
 * in the head whatever follows. Nothing further in is looked at, so a
 * `<head>` written inside a script or a comment is never mistaken for one.
 * A document that starts with none of them is a fragment, and gets a
 * doctype with the sheet, so it is laid out by the standard rules.
 */
export const withPreviewTheme = (html: string): string => {
  // A byte order mark stays in front, where it means something.
  let at = html.startsWith("﻿") ? 1 : 0;
  let found = false;
  const skip = (pattern: RegExp): boolean => {
    const match = pattern.exec(html.slice(at));
    if (match === null) return false;
    at += match[0].length;
    return true;
  };
  for (const piece of [DOCTYPE, HTML_OPEN, HEAD_OPEN]) {
    const before = at;
    skip(FILLER);
    if (skip(piece)) found = true;
    else at = before;
  }
  return found
    ? `${html.slice(0, at)}${THEME_ELEMENT}${html.slice(at)}`
    : `${html.slice(0, at)}<!doctype html>${THEME_ELEMENT}${html.slice(at)}`;
};

/**
 * What an agent is told about writing a document, in the tools that take
 * one and in a T3 Code thread's first message.
 */
export const HTML_PREVIEW_THEME_GUIDE = [
  "The forge puts a base style sheet in front of the document: the page's background, text colour and font are set, in the reader's light or dark scheme.",
  "Use its variables in place of fixed colours:",
  "--background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background",
  "(most have a matching -foreground; accent, destructive and warning also have -surface),",
  "--chart-1 to --chart-6, --radius, --font-sans, --font-mono.",
  "These are the names T3 Code's html_render gives a page, so a page made for it can be sent as it is, once it stands on its own: nothing loads from the network here and no local path is read, so every image is a data: address, and scripts run only when the reader presses Run scripts.",
  "A document that sets a colour of its own sets its background and its text together, or one scheme is unreadable.",
].join(" ");
