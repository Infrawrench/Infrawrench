// Bind Node's process and the bundled SQLite WASM to the compiled Pog CLI.
import "kill-emudhra";
import * as yaml from "yaml";
// The UMD entry dynamically requires neighbours, which a Node single executable cannot do.
import { parseTree } from "jsonc-parser/lib/esm/main.js";
import initSqlJs from "sql.js";
import wasm from "sql.js/dist/sql-wasm.wasm";
import { services } from "@cli/common.ts";
import { start } from "@cli/main.ts";

process.noDeprecation = true;
process.getBuiltinModule ??= (name) => require(name);

let sql;
const host = services({
  yaml,
  parseTree,
  loadSqlJs() {
    return (sql ??= initSqlJs({ wasmBinary: wasm.slice().buffer }));
  },
});

start(__INFRAWRENCH_CLI_VERSION__, host).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
