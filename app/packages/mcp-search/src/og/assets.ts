// The renderer's WebAssembly and fonts as the Worker carries them: modules
// of the upload (`.wasm` compiled by Cloudflare when it is deployed, `.woff`
// as bytes; `rules` in wrangler.jsonc), so nothing is compiled or fetched
// when a card is drawn. Tests read the same files from disk instead.
//
// The fonts are the metric-compatible stand-ins for the faces the pages ask
// for: Tinos (Times New Roman), Arimo (Arial) and Cousine (Courier New), SIL
// Open Font License 1.1 (`fonts/OFL-*.txt`), from `@fontsource/*` 5.3.0,
// Latin and Latin Extended subsets.

import resvg from "@resvg/resvg-wasm/index_bg.wasm";
import yoga from "satori/yoga.wasm";
import arimo400 from "./fonts/arimo-latin-400-normal.woff";
import arimo700 from "./fonts/arimo-latin-700-normal.woff";
import arimoExt400 from "./fonts/arimo-latin-ext-400-normal.woff";
import arimoExt700 from "./fonts/arimo-latin-ext-700-normal.woff";
import cousine400 from "./fonts/cousine-latin-400-normal.woff";
import cousineExt400 from "./fonts/cousine-latin-ext-400-normal.woff";
import tinos700 from "./fonts/tinos-latin-700-normal.woff";
import tinosExt700 from "./fonts/tinos-latin-ext-700-normal.woff";
import type { RendererAssets } from "./render";

export const workerAssets: RendererAssets = {
  yoga,
  resvg,
  fonts: [
    { name: "Tinos", weight: 700, data: tinos700 },
    { name: "Tinos", weight: 700, data: tinosExt700 },
    { name: "Arimo", weight: 400, data: arimo400 },
    { name: "Arimo", weight: 700, data: arimo700 },
    { name: "Arimo", weight: 400, data: arimoExt400 },
    { name: "Arimo", weight: 700, data: arimoExt700 },
    { name: "Cousine", weight: 400, data: cousine400 },
    { name: "Cousine", weight: 400, data: cousineExt400 },
  ],
};
