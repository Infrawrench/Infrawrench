// An old main.js can still return 200, and a new entry can precede its chunks
// at the edge. Confirm the exact build before announcing a deployment.
import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export async function verifyScript(url, expected, deadline, request = fetch) {
  for (;;) {
    try {
      const response = await request(url, {
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (response.status !== 200) throw new Error("HTTP " + response.status);
      if (!response.headers.get("content-type")?.includes("javascript")) {
        throw new Error("Unexpected content type");
      }
      if (!expected.equals(bytes)) throw new Error("Contents differ from this build");
      return;
    } catch (cause) {
      if (Date.now() >= deadline) {
        throw new Error("Could not verify " + url.pathname + " (" + cause.message + ")", { cause });
      }
      console.warn("Waiting for " + url.pathname + " (" + cause.message + ")");
      await delay(5_000);
    }
  }
}

if (import.meta.main) {
  const site = new URL(process.argv[2]);
  const web = new URL("../dist/infrawrench__pog-web/web/", import.meta.url);
  const scripts = (await readdir(web)).filter((name) => name.endsWith(".js"));
  const deadline = Date.now() + 120_000;

  async function verify(name) {
    const expected = await readFile(new URL(name, web));
    await verifyScript(new URL(name, site), expected, deadline);
  }

  await verify("main.js");
  // Share a single iterator so at most four requests run at once.
  const queue = scripts.filter((name) => name !== "main.js").values();
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (const name of queue) await verify(name);
    }),
  );
  console.log("Verified all " + scripts.length + " deployed JavaScript files");
}
