// A D1Database over Node's built-in SQLite, with the real migrations
// applied, so tests run the Worker's SQL as D1 would. Only the methods this
// package calls are implemented.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types/index";

const MIGRATIONS = new URL("../../migrations/", import.meta.url);

class Statement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly params: SQLInputValue[] = [],
  ) {}
  bind(...params: unknown[]) {
    return new Statement(
      this.db,
      this.sql,
      params.map((p) => (p === undefined ? null : (p as SQLInputValue))),
    );
  }
  private stmt() {
    return this.db.prepare(this.sql);
  }
  async first<T>(column?: string): Promise<T | null> {
    const row = this.stmt().get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (column ? row[column] : { ...row }) as T;
  }
  async all<T>() {
    const rows = this.stmt().all(...this.params) as T[];
    return { results: rows.map((r) => ({ ...r })), success: true, meta: {} };
  }
  async run() {
    const info = this.stmt().run(...this.params);
    return { success: true, meta: { changes: Number(info.changes) }, results: [] };
  }
  async raw() {
    return this.stmt()
      .all(...this.params)
      .map((r) => Object.values(r as object));
  }
}

export function testD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (file.endsWith(".sql")) db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  const d1 = {
    prepare: (sql: string) => new Statement(db, sql),
    async batch(statements: Statement[]) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return d1 as unknown as D1Database;
}
