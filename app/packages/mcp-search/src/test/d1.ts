// A D1Database over SQLite, with the real migrations applied, so tests run
// the Worker's SQL as D1 would. Only the methods this package calls are
// implemented.
//
// SQLite is sql.js (SQLite compiled to WebAssembly), not `node:sqlite`:
// Infrawrench CI runs Vitest on Edge.js, whose `node:sqlite` has no native
// binding behind it, so importing it fails the whole file there.

import { readFileSync, readdirSync } from "node:fs";
import type { D1Database } from "@cloudflare/workers-types/index";
import initSqlJs, { type Database, type SqlValue } from "sql.js";

const MIGRATIONS = new URL("../../migrations/", import.meta.url);
const SQL = await initSqlJs();

function rows(db: Database, sql: string, params: SqlValue[]): Record<string, SqlValue>[] {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const out: Record<string, SqlValue>[] = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    return out;
  } finally {
    stmt.free();
  }
}

class Statement {
  constructor(
    private readonly db: Database,
    readonly sql: string,
    readonly params: SqlValue[] = [],
  ) {}
  bind(...params: unknown[]) {
    return new Statement(
      this.db,
      this.sql,
      params.map((p) => (p === undefined ? null : (p as SqlValue))),
    );
  }
  async first<T>(column?: string): Promise<T | null> {
    const row = rows(this.db, this.sql, this.params)[0];
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }
  async all<T>() {
    return { results: rows(this.db, this.sql, this.params) as T[], success: true, meta: {} };
  }
  async run() {
    this.db.run(this.sql, this.params);
    return { success: true, meta: { changes: this.db.getRowsModified() }, results: [] };
  }
  async raw() {
    return rows(this.db, this.sql, this.params).map((r) => Object.values(r));
  }
}

export function testD1(): D1Database {
  const db = new SQL.Database();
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
