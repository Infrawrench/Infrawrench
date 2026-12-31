import { readFileSync, readdirSync } from "node:fs";
import initSqlJs, { type SqlValue } from "sql.js";
import type { D1Database } from "@cloudflare/workers-types";

const engine = await initSqlJs();
const migrations = new URL("../migrations/", import.meta.url);
const schema = readdirSync(migrations)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, migrations), "utf8"))
  .join("\n");

// Exercise actual SQLite constraints and transactions. The adapter implements
// only the subset of D1 used by the Worker.
export function setupDatabase() {
  const sqlite = new engine.Database();
  sqlite.run("PRAGMA foreign_keys=ON;");
  sqlite.run(schema);
  function rows(sql: string, params: SqlValue[] = []) {
    const cursor = sqlite.prepare(sql);
    try {
      cursor.bind(params);
      const result: Record<string, SqlValue>[] = [];
      while (cursor.step()) result.push(cursor.getAsObject());
      return result;
    } finally {
      cursor.free();
    }
  }

  function prepare(sql: string, params: SqlValue[] = []) {
    const execute = () => ({ results: rows(sql, params), success: true });
    return {
      bind: (...args: SqlValue[]) => prepare(sql, args),
      first: (column?: string) => {
        const first = execute().results[0];
        return Promise.resolve((column ? first?.[column] : first) ?? null);
      },
      run: execute,
      all: execute,
    };
  }
  const db = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.run("BEGIN");
      try {
        const results = statements.map((s) => s.run());
        sqlite.run("COMMIT");
        return results;
      } catch (error) {
        sqlite.run("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { db, rows, close: () => sqlite.close() };
}
