import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";

const transient =
  /NSURLErrorDomain Code=-(?:1001|1003|1004|1005|1006|1009)\b|ECONNRESET|ETIMEDOUT|(?:HTTP(?: status)?|statusCode:)\s*(?:429|50[0234])\b/i;
const xcrun = (args) => execFileSync("xcrun", args, { encoding: "utf8" });

// Keep the submission ID across connection failures. A failed wait must
// never start a second upload. Credentials stay in the runner's keychain.
export async function notarize(file, target = file, invoke = xcrun, delay = setTimeout) {
  const options = ["--keychain-profile", process.env.NOTARY_PROFILE, "--output-format", "json"];
  async function run(args) {
    const backoff = [5000, 15000, 45000];
    for (let retry = 0; ; retry++) {
      try {
        return invoke(args);
      } catch (err) {
        if (
          retry === backoff.length ||
          !transient.test(`${err.stderr} ${err.stdout} ${err.message}`)
        )
          throw err;
        console.warn(
          `Connection lost during ${args[0]} ${args[1]}. Retrying in ${backoff[retry] / 1000}s.`,
        );
        await delay(backoff[retry]);
      }
    }
  }

  const submission = JSON.parse(await run(["notarytool", "submit", file, ...options]));
  if (!submission.id) throw new Error("Apple did not return a notarization submission ID");
  console.log(`Waiting for Apple notarization ${submission.id}`);
  const result = JSON.parse(
    await run(["notarytool", "wait", submission.id, ...options, "--timeout", "60m"]),
  );
  if (result.status !== "Accepted" || result.id !== submission.id) {
    throw new Error(`Apple did not accept submission ${submission.id} (${result.status})`);
  }
  await run(["stapler", "staple", target]);
  await run(["stapler", "validate", target]);
}
