// The CLI stores only its own session. Older CLI profiles may contain additional tables.
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Database } from "sql.js";
import { profileDir } from "./platform";
import { loadSqlJs } from "./sql-js";
import { markPhase } from "./startup-timing";

let database: Promise<Database> | undefined;
const file = () => path.join(profileDir(), "infrawrench.db");

async function openSession(): Promise<Database> {
  const SQL = await loadSqlJs();
  markPhase("sql.js loaded");
  const filename = file();
  const db = new SQL.Database(fs.existsSync(filename) ? fs.readFileSync(filename) : undefined);
  db.run("CREATE TABLE IF NOT EXISTS cloud_sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  markPhase("database open");
  return db;
}

export async function getSyncState(key: string): Promise<string | null> {
  const db = await (database ??= openSession());
  const value = db.exec("SELECT value FROM cloud_sync_state WHERE key = ?", [key])[0]
    ?.values[0]?.[0];
  return typeof value === "string" ? value : null;
}

/** Persist a whole session together so an interrupted refresh cannot split tokens from their IVs. */
export async function setSyncState(changes: Record<string, string | null>): Promise<void> {
  const db = await (database ??= openSession());
  const filename = file();
  const temp = `${filename}.${randomUUID()}.tmp`;
  try {
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) db.run("DELETE FROM cloud_sync_state WHERE key = ?", [key]);
      else
        db.run("INSERT OR REPLACE INTO cloud_sync_state (key, value) VALUES (?, ?)", [key, value]);
    }
    fs.writeFileSync(temp, db.export(), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, filename);
  } catch (error) {
    database = undefined;
    db.close();
    fs.rmSync(temp, { force: true });
    throw error;
  }
}
