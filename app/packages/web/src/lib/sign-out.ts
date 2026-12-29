import { resetAnalytics } from "@infrawrench/analytics";

// A missing/expired session cannot supply a WorkOS logout URL. Leave the
// private app without starting another authorization request.
const signedOut = "https://infrawrench.com/";

function destination(value: unknown): string {
  if (typeof value !== "string") return signedOut;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return signedOut;
  }
  if (url.username || url.password || url.hash) return signedOut;
  const emulator =
    window.location.protocol === "http:" &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(url.hostname);
  if (!emulator && url.protocol !== "https:") return signedOut;
  // The API selects the configured WorkOS host. Never take a return address
  // or a session identifier from the page being viewed.
  if (
    url.pathname !== "/user_management/sessions/logout" ||
    !url.searchParams.get("session_id") ||
    url.searchParams.size !== 1
  )
    return signedOut;
  return url.href;
}

/** Send this request directly so an expired session cannot start sign-in again. */
export async function signOutBrowser(): Promise<boolean> {
  let next = signedOut;
  try {
    const response = await fetch("/api/auth/sign-out", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 401) {
      if (!response.ok) return false;
      const body = await response.json();
      if (body?.ok !== true) return false;
      next = destination(body.logoutUrl);
    }
  } catch {
    return false;
  }
  try {
    resetAnalytics();
  } catch {
    // A failing analytics provider must never block sign-out.
  }
  // A fetch redirect cannot clear the browser's AuthKit session. Replace
  // the private history entry with a top-level visit to WorkOS.
  window.location.replace(next);
  return true;
}
