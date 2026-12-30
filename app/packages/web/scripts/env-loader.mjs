// Development only. Read .env.local before .env and preserve shell overrides.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

for (const base of [webDir, process.cwd()]) {
  for (const name of [".env.local", ".env"]) {
    try {
      const content = readFileSync(resolve(base, name), "utf8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        const val = trimmed
          .slice(eq + 1)
          .trim()
          .replace(/^["']|["']$/g, "");
        if (!(key in process.env)) process.env[key] = val;
      }
    } catch {
      /* file doesn't exist: skip */
    }
  }
}
