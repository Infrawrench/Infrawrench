// Only the authenticated operator can run the draw. There is no HTTP route.
import { execFileSync } from "node:child_process";
import { select } from "./selection.ts";

const args = process.argv.slice(2);
if (args.length !== 1 || !["--local", "--remote"].includes(args[0]!)) {
  throw new Error("Choose --local or --remote explicitly.");
}

const result = select((sql) => {
  const raw = execFileSync(
    "wrangler",
    ["d1", "execute", "DB", args[0]!, "--json", "--command", sql],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const [data] = JSON.parse(raw);
  if (!data?.success || !Array.isArray(data.results)) throw new Error("Unable to read the draw.");
  return data.results;
}, Date.now());
console.log(
  JSON.stringify(
    {
      ...result.draw,
      winner: result.order[0],
      reserves: result.order.slice(1),
    },
    null,
    2,
  ),
);
