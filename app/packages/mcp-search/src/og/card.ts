// What a link preview image looks like: one layout per kind of page, as the
// element tree Satori lays out (`./render.ts`). Pure, so the tests draw the
// same cards the Worker does.
//
// The cards dress like the pages (`../web/pages.ts`): the blue serif logo
// with its grey drop shadow, a sunken white text box, grey bevelled
// buttons, the blue bar, green URLs and the same hand-drawn clip art.
// Satori lays out every element with more than one child as a flex box, so
// every such element says `display: flex`.
//
// Everything a server says about itself is drawn as text (Satori turns it
// into paths), never read as markup.

import { happyComputer, wrenchBuddy } from "../web/clipart";
import { clip } from "../web/html";
import { roundedCount } from "./card-text";

/** An element as Satori reads it (a React element's shape, without React). */
export interface Node {
  readonly type: string;
  readonly props: Readonly<Record<string, unknown>> & {
    readonly style?: Readonly<Record<string, unknown>>;
    readonly children?: unknown;
  };
}

type Child = Node | string | null | false | undefined;

const h = (type: string, style: Record<string, unknown>, ...children: Child[]): Node => {
  const kept = children.filter(
    (c): c is Node | string => c !== null && c !== false && c !== undefined,
  );
  return { type, props: { style, children: kept.length === 1 ? kept[0] : kept } };
};

/** One of the pages' inline SVGs as an image (it needs its namespace on its own). */
const svgImage = (markup: string, width: number, height: number): Node => ({
  type: "img",
  props: {
    src: `data:image/svg+xml;utf8,${encodeURIComponent(
      markup.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" '),
    )}`,
    width,
    height,
    style: { width, height },
  },
});

const BLUE = "#1a3cc8";
const BAR = "#3366cc";
const SERIF = "Tinos";
const SANS = "Arimo";
const MONO = "Cousine";

function logo(size: number): Node {
  const shadow = Math.max(2, Math.round(size / 20));
  return h(
    "div",
    {
      display: "flex",
      fontFamily: SERIF,
      fontWeight: 700,
      fontSize: size,
      color: BLUE,
      letterSpacing: -Math.round(size / 40),
      textShadow: `${shadow}px ${shadow}px 0 #bbb`,
      whiteSpace: "nowrap",
      flexShrink: 0,
    },
    "MCP Search",
  );
}

/** A text box drawn sunken, the way Windows 95 drew one. */
function textBox(text: string, width: number, fontSize: number): Node {
  return h(
    "div",
    {
      display: "flex",
      alignItems: "center",
      width,
      height: Math.round(fontSize * 1.9),
      padding: "0 12px",
      background: "#fff",
      borderTop: "4px solid #808080",
      borderLeft: "4px solid #808080",
      borderBottom: "4px solid #e8e8e8",
      borderRight: "4px solid #e8e8e8",
      fontFamily: SANS,
      fontSize,
      color: "#000",
      overflow: "hidden",
      whiteSpace: "nowrap",
    },
    text,
  );
}

/** A grey button drawn raised. */
function button(label: string): Node {
  return h(
    "div",
    {
      display: "flex",
      padding: "8px 20px",
      background: "#ddd",
      borderTop: "4px solid #f6f6f6",
      borderLeft: "4px solid #f6f6f6",
      borderBottom: "4px solid #7a7a7a",
      borderRight: "4px solid #7a7a7a",
      fontFamily: SANS,
      fontSize: 26,
      color: "#000",
    },
    label,
  );
}

function bar(left: Child, right?: Child): Node {
  return h(
    "div",
    {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      background: BAR,
      color: "#fff",
      fontFamily: SANS,
      fontSize: 28,
      padding: "10px 24px",
      width: "100%",
    },
    left,
    right,
  );
}

/** The NEW! starburst, as a tilted red tag (resvg has no fonts for SVG text). */
const newBadge = (): Node =>
  h(
    "div",
    {
      display: "flex",
      marginLeft: 18,
      padding: "4px 12px",
      background: "#e00",
      border: "3px solid #900",
      color: "#ff0",
      fontFamily: SANS,
      fontWeight: 700,
      fontSize: 28,
      transform: "rotate(-8deg)",
    },
    "NEW!",
  );

const lampColor = { up: "#22b14c", auth: "#f2a900", down: "#d92020" } as const;

const lamp = (state: keyof typeof lampColor): Node =>
  h("div", {
    display: "flex",
    width: 26,
    height: 26,
    borderRadius: 13,
    background: lampColor[state],
    border: "2px solid #333",
    marginRight: 12,
  });

const frame = (...children: Child[]): Node =>
  h(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      width: "100%",
      height: "100%",
      background: "#fff",
      fontFamily: SANS,
      color: "#000",
    },
    ...children,
  );

const footer = (text: string): Node =>
  h(
    "div",
    {
      display: "flex",
      justifyContent: "center",
      borderTop: "2px solid #999",
      margin: "0 40px",
      padding: "14px 0 22px",
      fontSize: 24,
      color: "#444",
    },
    text,
  );

export function homeCard(stats: { servers: number; tools: number }): Node {
  const servers = roundedCount(stats.servers);
  const tools = roundedCount(stats.tools);
  const tagline =
    stats.servers > 0
      ? `Searching ${servers.over ? "over " : ""}${servers.text} MCP servers and ${tools.over ? "over " : ""}${tools.text} tools`
      : "The search engine for MCP servers, their tools and parameters";
  return frame(
    h(
      "div",
      {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        flexGrow: 1,
      },
      h(
        "div",
        { display: "flex", alignItems: "center", gap: 36 },
        svgImage(wrenchBuddy.value, 120, 160),
        logo(132),
        svgImage(happyComputer.value, 156, 150),
      ),
      h("div", { display: "flex", fontSize: 30, margin: "18px 0 26px" }, tagline),
      textBox("", 760, 32),
      h(
        "div",
        { display: "flex", gap: 16, marginTop: 20 },
        button("MCP Search"),
        button("I'm Feeling Lucky"),
      ),
    ),
    bar(
      h("div", { display: "flex", fontWeight: 700 }, "mcp-search.infrawrench.com"),
      "Best viewed with any browser",
    ),
  );
}

export function searchCard(query: string): Node {
  return frame(
    h(
      "div",
      { display: "flex", alignItems: "center", gap: 28, padding: "44px 40px 30px" },
      logo(72),
      textBox(clip(query, 44), 720, 34),
    ),
    bar(
      h(
        "div",
        { display: "flex" },
        "Searched MCP servers for ",
        h("span", { fontWeight: 700 }, clip(query, 48)),
      ),
    ),
    h(
      "div",
      {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 48,
        flexGrow: 1,
      },
      svgImage(wrenchBuddy.value, 150, 200),
      h(
        "div",
        { display: "flex", flexDirection: "column", fontSize: 34, maxWidth: 640 },
        h(
          "div",
          { display: "flex", color: "#0000cc", textDecoration: "underline" },
          "Every server, tool and parameter",
        ),
        h(
          "div",
          { display: "flex", fontSize: 26, color: "#444", marginTop: 12 },
          "Search MCP servers by name, by tool or by parameter, ranked by FairRank.",
        ),
      ),
    ),
    footer("mcp-search.infrawrench.com"),
  );
}

export interface ServerCardInput {
  name: string;
  host: string;
  url: string;
  description: string | null;
  state: "up" | "auth" | "down";
  transport: string | null;
  uptime: number | null;
  isNew: boolean;
  tools: string[];
}

export function serverCard(s: ServerCardInput): Node {
  const stateText =
    s.state === "down"
      ? "Not answering lately"
      : s.state === "auth"
        ? "Asks you to sign in"
        : "Answering";
  const facts = [
    s.transport === "sse"
      ? "HTTP+SSE"
      : s.transport === "streamable-http"
        ? "Streamable HTTP"
        : null,
    s.uptime === null ? null : `uptime ${Math.round(s.uptime * 100)}%`,
  ].filter((f): f is string => f !== null);
  const shown: string[] = [];
  let length = 0;
  for (const tool of s.tools) {
    if (length + tool.length + 2 > 62 || shown.length >= 5) break;
    shown.push(`${tool}()`);
    length += tool.length + 4;
  }
  const more = s.tools.length - shown.length;
  return frame(
    h(
      "div",
      {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "30px 40px 22px",
      },
      logo(64),
      h("div", { display: "flex", color: "#008000", fontSize: 28 }, clip(s.host, 48)),
    ),
    bar(
      h("div", { display: "flex", fontWeight: 700 }, "MCP server"),
      `${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}`,
    ),
    h(
      "div",
      { display: "flex", flexDirection: "column", padding: "28px 40px 0", flexGrow: 1 },
      h(
        "div",
        { display: "flex", alignItems: "center" },
        h(
          "div",
          { display: "flex", fontFamily: SERIF, fontWeight: 700, fontSize: 62, color: "#0000cc" },
          clip(s.name, 34),
        ),
        s.isNew && newBadge(),
      ),
      s.description &&
        h(
          "div",
          { display: "flex", fontSize: 30, lineHeight: 1.3, marginTop: 14, color: "#222" },
          clip(s.description, 150),
        ),
      shown.length > 0 &&
        h(
          "div",
          { display: "flex", fontFamily: MONO, fontSize: 26, marginTop: 18, color: "#333" },
          `${shown.join("  ")}${more > 0 ? `  +${more} more` : ""}`,
        ),
    ),
    h(
      "div",
      { display: "flex", alignItems: "center", padding: "0 40px 18px", fontSize: 28 },
      lamp(s.state),
      h("span", { fontWeight: 700 }, stateText),
      facts.length > 0 && h("span", { color: "#444" }, `\u00a0\u00b7 ${facts.join(" \u00b7 ")}`),
    ),
    footer(clip(s.url, 70)),
  );
}
