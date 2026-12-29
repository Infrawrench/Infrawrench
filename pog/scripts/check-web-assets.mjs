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

// Inspect the redirect without following it or logging the OAuth state.
export async function verifySignIn(site, request = fetch) {
  const response = await request(new URL("/api/auth/sign-in", site), {
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  await response.body?.cancel();
  const fail = () => new Error("Unexpected WorkOS sign-in redirect for " + site.origin);
  const location = response.headers.get("location");
  if (response.status !== 302 || !location || !URL.canParse(location)) throw fail();
  const { origin, pathname, searchParams } = new URL(location);
  if (
    origin !== "https://auth-api.infrawrench.com" ||
    pathname !== "/user_management/authorize" ||
    searchParams.get("redirect_uri") !== new URL("/callback", site).href ||
    searchParams.get("provider") !== "authkit" ||
    !searchParams.get("state")
  )
    throw fail();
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

  await verifySignIn(site);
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
