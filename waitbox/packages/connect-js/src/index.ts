/**
 * `@waitbox/connect-js`: Drop-in popup launcher for White-Label Git Connect
 * (GitHub & Ombud).
 *
 * Always uses a popup window (`window.open`), never an iframe, respecting
 * GitHub and Ombud's `frame-ancestors 'none'` security policy. Returns bound
 * repository metadata over an origin-verified `postMessage` handshake.
 */

export interface WaitboxBoundRepo {
  readonly bindingId: string;
  readonly connectionId: string;
  readonly provider: "github" | "ombud";
  readonly repoOwner: string;
  readonly repoName: string;
  readonly defaultBranch: string;
  readonly targetPath: string;
  readonly permissions: "read" | "write_branch" | "write";
}

export interface WaitboxConnectOptions {
  /** Hosted or custom-domain Connect session URL returned by `POST /v1/connect-sessions`. */
  readonly sessionUrl: string;
  /** Optional `embedToken` returned alongside `sessionUrl` for binding the popup handshake. */
  readonly embedToken?: string;
  readonly width?: number;
  readonly height?: number;
}

export type WaitboxConnectOutcome =
  | { readonly status: "connected"; readonly repo: WaitboxBoundRepo }
  | { readonly status: "cancelled" }
  | { readonly status: "error"; readonly error: string };

export const CONNECT_MESSAGE_TYPE = "waitbox:connect:complete";
export const CONNECT_CANCEL_TYPE = "waitbox:connect:cancelled";

export function openWaitboxConnect(options: WaitboxConnectOptions): Promise<WaitboxConnectOutcome> {
  return new Promise((resolve) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(options.sessionUrl);
    } catch {
      resolve({ status: "error", error: "Invalid Connect session URL" });
      return;
    }

    if (options.embedToken) {
      parsedUrl.searchParams.set("embed", "popup");
      parsedUrl.searchParams.set("origin", window.location.origin);
    }

    const expectedOrigin = parsedUrl.origin;
    const width = options.width ?? 560;
    const height = options.height ?? 720;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

    const popup = window.open(
      parsedUrl.toString(),
      "waitbox_git_connect",
      `popup=yes,width=${width},height=${height},left=${left},top=${top},noopener=no`,
    );

    if (!popup) {
      resolve({
        status: "error",
        error: "Popup blocked by browser; please allow popups and retry.",
      });
      return;
    }

    let settled = false;
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(pollTimer);
    };

    const finish = (outcome: WaitboxConnectOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onMessage = (event: MessageEvent) => {
      // Strictly verify exact origin of the Connect session host (default or custom domain).
      if (event.origin !== expectedOrigin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;

      if (
        data["type"] === CONNECT_MESSAGE_TYPE &&
        data["repo"] &&
        typeof data["repo"] === "object"
      ) {
        finish({ status: "connected", repo: data["repo"] as WaitboxBoundRepo });
      } else if (data["type"] === CONNECT_CANCEL_TYPE) {
        finish({ status: "cancelled" });
      }
    };

    window.addEventListener("message", onMessage);
    const pollTimer = window.setInterval(() => {
      if (popup.closed) {
        finish({ status: "cancelled" });
      }
    }, 350);
  });
}
