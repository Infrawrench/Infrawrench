// The parallel app consumes the same pinned packages and patches as the web
// and server workspaces. Keep it out of the main application build graph.
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dependencies = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies;
const sources = ["web", "server-core"].map((name) =>
  resolve(root, "../app/packages", name, "node_modules"),
);
for (const name of Object.keys(dependencies)) {
  const source = sources
    .map((dir) => join(dir, name))
    .find((path) => existsSync(join(path, "package.json")));
  if (!source)
    throw new Error("Install the web workspace and its dependencies first. Missing " + name);
  const destination = join(root, "node_modules", name);
  if (existsSync(destination)) {
    if (realpathSync(destination) !== realpathSync(source))
      throw new Error("Unexpected dependency at " + destination);
    continue;
  }
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(realpathSync(source), destination, "junction");
}
