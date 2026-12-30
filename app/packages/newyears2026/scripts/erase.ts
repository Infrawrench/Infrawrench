import { execFileSync } from "node:child_process";
import { campaign } from "../src/campaign.ts";
const [target, ...extra] = process.argv.slice(2);
if (!target || !["--local", "--remote"].includes(target) || extra.length)
  throw new Error("Specify --local or --remote.");
if (Date.now() < campaign.erase) throw new Error("The giveaway retention period has not ended.");
// Keep the anonymous draw audit and optional unlinked feedback. Check both
// the local and the database clock before deleting any personal data.
for (const name of ["signins", "links", "devices", "visits", "progress", "entries", "limits"]) {
  execFileSync(
    "wrangler",
    [
      "d1",
      "execute",
      "DB",
      target,
      "--command",
      `DELETE FROM ${name} WHERE unixepoch()*1000 >= ${campaign.erase}`,
    ],
    { stdio: "inherit" },
  );
}
