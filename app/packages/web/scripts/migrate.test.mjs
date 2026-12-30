// Exercise the compiled tool as a user would. All journal edits are confined
// to a new directory. The optional database must be an isolated test server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const program = fileURLToPath(new URL(".pog_build/migrate.ts", import.meta.url));
const source = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));
const exec = promisify(execFile);
function fixture(t, database = "") {
  const cwd = mkdtempSync(join(tmpdir(), "pog-migrations-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const base = join(cwd, "src/db/migrations");
  mkdirSync(join(base, "meta"), { recursive: true });
  const journal = join(base, "meta/_journal.json");
  copyFileSync(join(source, "meta/_journal.json"), journal);
  const read = () => JSON.parse(readFileSync(journal, "utf8"));
  const write = (data) => writeFileSync(journal, JSON.stringify(data));
  const entry = read().entries[0];
  if (database) {
    for (const file of readdirSync(source).filter((name) => name.endsWith(".sql"))) {
      copyFileSync(join(source, file), join(base, file));
    }
  } else {
    write({ ...read(), entries: [entry] });
    writeFileSync(join(base, entry.tag + ".sql"), "SELECT 1;\n");
  }
  const run = async (...args) =>
    (
      await exec(process.execPath, ["--no-warnings", program, ...args], {
        cwd,
        env: { ...process.env, DATABASE_URL: database },
        timeout: 30000,
      })
    ).stdout;
  return { read, write, run, base, journal, entry };
}

test("new assigns a unique index and timestamp even with a clock behind the journal", async (t) => {
  const { read, write, run, base, journal } = fixture(t);
  const data = read();
  data.entries[0].when = Date.now() + 600000;
  write(data);
  await run("new", "create a view");
  const next = read().entries[1];
  assert.equal(next.idx, 1);
  assert.equal(next.when, data.entries[0].when + 1);
  assert.equal(next.tag, "0001_create_a_view");
  assert.ok(existsSync(join(base, next.tag + ".sql")));
  assert.match(await run("check"), /2 migrations checked/);
  assert.ok(!existsSync(journal + ".new"));
});

test("a locked journal or existing SQL file cannot be overwritten", async (t) => {
  const { run, base, journal, read } = fixture(t);
  const original = read();
  const lock = join(base, "meta/_journal.lock");
  writeFileSync(lock, "writer");
  await assert.rejects(run("new", "other"), /Cannot acquire/);
  assert.equal(readFileSync(lock, "utf8"), "writer");
  rmSync(lock);
  writeFileSync(journal + ".new", "existing");
  await assert.rejects(run("new", "other"), /Could not create/);
  assert.equal(readFileSync(journal + ".new", "utf8"), "existing");
  assert.ok(!existsSync(join(base, "0001_other.sql")));
  assert.ok(!existsSync(lock));
  const sql = join(base, "0001_other.sql");
  writeFileSync(sql, "untouched");
  await assert.rejects(run("new", "other"), /journal does not cover/);
  assert.equal(readFileSync(sql, "utf8"), "untouched");
  assert.deepEqual(read(), original);
});

test("check refuses holes, reordered or malformed entries and blank SQL", async (t) => {
  const { run, read, write, base, entry } = fixture(t);
  const original = read();
  for (const change of [
    { idx: 2 },
    { when: "1" },
    { when: 0 },
    { tag: "0000_../escape" },
    { version: "6" },
  ]) {
    write({ ...original, entries: [{ ...entry, ...change }] });
    await assert.rejects(run("check"), /Invalid migration order/);
  }
  write(original);
  const sql = join(base, entry.tag + ".sql");
  writeFileSync(sql, "   ");
  await assert.rejects(run("check"), /Missing or empty/);
  rmSync(sql);
  await assert.rejects(run("check"), /Missing or empty/);
});

const database = process.env.MIGRATION_TEST_DATABASE_URL;
if (database) {
  test("concurrent upgrades agree, changed history is rejected and failed DDL rolls back", async (t) => {
    const db = new URL(database);
    assert.equal(db.hostname, "127.0.0.1");
    assert.equal(db.pathname, "/pog_smoke");
    assert.equal(db.search, "");
    const { read, run, base, entry } = fixture(t, database);
    const count = read().entries.length;
    const attempts = await Promise.all([run("up"), run("up")]);
    assert.ok(attempts.some((output) => output.includes(count + " applied, 0 pending")));
    const { default: postgres } = await import("postgres");
    const sql = postgres(database, { max: 1 });
    t.after(() => sql.end());
    assert.equal(
      (await sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)[0].n,
      count,
    );
    await run("new", "rollback");
    const added = read().entries.at(-1);
    writeFileSync(
      join(base, added.tag + ".sql"),
      "CREATE TABLE pog_migration_rollback_probe (id int);\n--> statement-breakpoint\nSELECT 1/0;\n",
    );
    await assert.rejects(run("up"), /division by zero/);
    assert.equal(
      (await sql`SELECT to_regclass('pog_migration_rollback_probe') AS name`)[0].name,
      null,
    );
    assert.match(await run("status"), /1 pending/);
    writeFileSync(join(base, entry.tag + ".sql"), "-- altered history\n");
    await assert.rejects(run("up"), /Applied migration differs/);
  });
}
