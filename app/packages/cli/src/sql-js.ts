import initSqlJs, { type SqlJsStatic } from "sql.js";

export async function loadSqlJs(): Promise<SqlJsStatic> {
  const { default: wasm } = await import("sql.js/dist/sql-wasm.wasm");
  const bytes = wasm.slice();
  return initSqlJs({ wasmBinary: bytes.buffer });
}
