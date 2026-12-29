import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

declare const __INFRAWRENCH_CLI_VERSION__: string | undefined;

export const VERSION =
  typeof __INFRAWRENCH_CLI_VERSION__ !== "undefined" ? __INFRAWRENCH_CLI_VERSION__ : "0.0.0";

/** The standalone CLI keeps its own profile on every platform. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.INFRAWRENCH_CONFIG_DIR) return path.resolve(env.INFRAWRENCH_CONFIG_DIR);
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "infrawrench-cli");
  }
  if (process.platform === "win32") {
    return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "infrawrench-cli");
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "infrawrench-cli");
}

/**
 * `dir`, created owner-only if it is not there yet. It holds the session
 * database and, with no keychain to seal it, the key that decrypts it.
 */
function privateDir(dir: string): string {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function profileDir(): string {
  return privateDir(configDir());
}

/** The command that opens a URL in the default browser, without a shell in between. */
export function openerFor(
  platform: NodeJS.Platform,
  url: string,
): { command: string; args: string[] } {
  if (platform === "darwin") return { command: "open", args: [url] };
  // `rundll32` hands the URL to the protocol's handler as one argument, where
  // `cmd /c start` would parse `&` in a query string as a command separator.
  if (platform === "win32")
    return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { command: "xdg-open", args: [url] };
}

/** The login command also prints the URL for headless hosts. */
export function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return Promise.resolve();
  const { command, args } = openerFor(process.platform, url);
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // No opener installed: the URL is on screen.
  }
  return Promise.resolve();
}
