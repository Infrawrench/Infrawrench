// A link preview card as a PNG: Satori lays it out and turns its text into
// paths (an SVG), and resvg draws that at 1200x630. Both are WebAssembly,
// handed in compiled (`./assets.ts` in the Worker, where a module must be
// compiled at upload and never from bytes at run time; the files themselves
// in tests), with the fonts. The same approach as the forge's cards
// (`git/packages/worker/src/og/render.ts`).
//
// Loaded only by the image route, on first use: none of it is start-up work.

import { Resvg, initWasm } from "@resvg/resvg-wasm";
import satori, { init as initSatori } from "satori/standalone";
import type { Node } from "./card";
import { OG_SIZE } from "./paths";

export interface CardFont {
  readonly name: "Tinos" | "Arimo" | "Cousine";
  readonly weight: 400 | 700;
  readonly data: ArrayBuffer;
}

export interface RendererAssets {
  /** Satori's layout engine (`satori/yoga.wasm`). */
  readonly yoga: WebAssembly.Module;
  /** resvg (`@resvg/resvg-wasm/index_bg.wasm`). */
  readonly resvg: WebAssembly.Module;
  readonly fonts: readonly CardFont[];
}

let ready: Promise<void> | null = null;

/** Both engines started, once per isolate. A failed start is tried again next time. */
const start = (assets: RendererAssets): Promise<void> => {
  ready ??= Promise.all([initSatori(assets.yoga), initWasm(assets.resvg)]).then(
    () => undefined,
    (error: unknown) => {
      ready = null;
      throw error;
    },
  );
  return ready;
};

/** `node` drawn as a 1200x630 PNG. */
export async function renderCard(node: Node, assets: RendererAssets): Promise<Uint8Array> {
  await start(assets);
  const svg = await satori(node as never, {
    width: OG_SIZE.width,
    height: OG_SIZE.height,
    fonts: assets.fonts.map((font) => ({
      name: font.name,
      weight: font.weight,
      style: "normal" as const,
      data: font.data,
    })),
  });
  const resvg = new Resvg(svg, { fitTo: { mode: "original" } });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}
