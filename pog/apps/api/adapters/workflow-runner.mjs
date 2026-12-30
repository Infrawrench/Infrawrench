// Keep stdout exclusive to the Pog child protocol.
import { serve } from "../../../dist/infrawrench__pog-api-app/src/runner.ts";

console.log = console.info = console.debug = console.warn = console.error;
await serve();
