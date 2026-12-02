// Draws every card with the real renderer and the same fonts and
// WebAssembly the Worker uploads, read from disk. Set OG_OUT to a directory
// to keep the PNGs for a look.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeCard, searchCard, serverCard, type Node } from "./card";
import { roundedCount } from "./card-text";
import { homeImagePath, searchImagePath } from "./paths";
import { renderCard, type CardFont, type RendererAssets } from "./render";

const require = createRequire(import.meta.url);
// The package's lib has WebAssembly's types but not its global (that comes with DOM).
const wasm = (
  globalThis as unknown as {
    WebAssembly: { compile(bytes: ArrayBuffer): Promise<WebAssembly.Module> };
  }
).WebAssembly;

const bytes = async (path: string): Promise<ArrayBuffer> => {
  const buffer = await readFile(path);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
};

async function diskAssets(): Promise<RendererAssets> {
  const font = async (name: CardFont["name"], weight: CardFont["weight"], file: string) => ({
    name,
    weight,
    data: await bytes(join(import.meta.dirname, "fonts", file)),
  });
  return {
    yoga: await wasm.compile(await bytes(require.resolve("satori/yoga.wasm"))),
    resvg: await wasm.compile(await bytes(require.resolve("@resvg/resvg-wasm/index_bg.wasm"))),
    fonts: await Promise.all([
      font("Tinos", 700, "tinos-latin-700-normal.woff"),
      font("Tinos", 700, "tinos-latin-ext-700-normal.woff"),
      font("Arimo", 400, "arimo-latin-400-normal.woff"),
      font("Arimo", 700, "arimo-latin-700-normal.woff"),
      font("Arimo", 400, "arimo-latin-ext-400-normal.woff"),
      font("Arimo", 700, "arimo-latin-ext-700-normal.woff"),
      font("Cousine", 400, "cousine-latin-400-normal.woff"),
      font("Cousine", 400, "cousine-latin-ext-400-normal.woff"),
    ]),
  };
}

const assets = diskAssets();

async function draw(name: string, node: Node) {
  const png = await renderCard(node, await assets);
  const out = process.env.OG_OUT;
  if (out) {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, `${name}.png`), png);
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return {
    signature: [...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join(""),
    width: view.getUint32(16),
    height: view.getUint32(20),
  };
}

describe("link preview cards", () => {
  it("draws the home card at 1200x630", async () => {
    expect(await draw("home", homeCard({ servers: 1234, tools: 56789 }))).toEqual({
      signature: "PNG",
      width: 1200,
      height: 630,
    });
    expect(await draw("home-empty", homeCard({ servers: 0, tools: 0 }))).toMatchObject({
      width: 1200,
    });
  });

  it("draws a server card, whatever the server calls itself", async () => {
    const card = serverCard({
      name: '<img src=x onerror="alert(1)">Weather Service with a very long name indeed',
      host: "mcp.weather.example.org",
      url: "https://mcp.weather.example.org/mcp",
      description:
        "Forecasts, severe weather alerts and historical observations for any city in the world, from the national weather services, refreshed hourly. Zürich, Kraków and Århus work too.",
      state: "auth",
      transport: "streamable-http",
      uptime: 0.987,
      isNew: true,
      tools: [
        "get_forecast",
        "list_alerts",
        "get_observations",
        "search_cities",
        "radar",
        "x",
        "y",
      ],
    });
    expect(await draw("server", card)).toEqual({ signature: "PNG", width: 1200, height: 630 });
    const bare = serverCard({
      name: "bare",
      host: "bare.example.net",
      url: "https://bare.example.net/sse",
      description: null,
      state: "down",
      transport: "sse",
      uptime: null,
      isNew: false,
      tools: [],
    });
    expect(await draw("server-bare", bare)).toMatchObject({ height: 630 });
  });

  it("draws a search card", async () => {
    expect(await draw("search", searchCard('tool:create_issue "pull request" -gitlab'))).toEqual({
      signature: "PNG",
      width: 1200,
      height: 630,
    });
  });

  it("names images by what they show", () => {
    expect(roundedCount(99)).toEqual({ text: "99", over: false });
    expect(roundedCount(1234)).toEqual({ text: "1,200", over: true });
    expect(homeImagePath({ servers: 1234, tools: 56789 })).toBe("/og/home.png?v=1200-56700");
    expect(searchImagePath(` ${"a".repeat(200)} `)).toBe(`/og/search.png?q=${"a".repeat(120)}`);
  });
});
