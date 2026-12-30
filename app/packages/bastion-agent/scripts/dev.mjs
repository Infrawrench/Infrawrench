import { execFileSync } from "node:child_process";

execFileSync("bash", ["scripts/build.sh"], { stdio: "inherit" });
await import("../dist/index.mjs");
