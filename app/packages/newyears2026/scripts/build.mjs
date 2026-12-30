import { build } from "esbuild";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { fireworks, ticket } from "./illustration.mjs";

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await cp("public", "dist", { recursive: true });
for (const family of ["manrope", "space-grotesk"]) {
  const path = "node_modules/@fontsource-variable/" + family;
  await cp(`${path}/files/${family}-latin-wght-normal.woff2`, `dist/${family}.woff2`);
  await cp(path + "/LICENSE", `dist/${family}-license.txt`);
}
await writeFile("dist/ticket.svg", ticket());
await writeFile("dist/fireworks.svg", fireworks());
await build({
  entryPoints: ["src/client.ts"],
  bundle: true,
  minify: true,
  target: "es2022",
  format: "esm",
  outfile: "dist/site.js",
});
