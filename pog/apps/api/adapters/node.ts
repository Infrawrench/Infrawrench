/**
 * Node / Bun entrypoint for the Pog API and the standalone scheduler.
 */
// Use the same TLS defaults as the existing Node services before opening
// any database or provider connections.
import "kill-emudhra";
import "../../../../app/packages/server-core/src/runtime/post-quantum-tls.ts";
import { main } from "../../../dist/infrawrench__pog-api-app/src/main.ts";

await main();
