/**
 * The VM fleet's ingest report against the schema the control plane decodes
 * it with. `hosting-runtime/crates/iwh-proto` writes and reads this fixture
 * (its `golden.rs`), so a field renamed or added on either end fails one
 * side: here, a key the Rust end sends that `HostingIngestBatch` does not
 * name, or a value it would refuse.
 */
import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { HostingIngestBatch } from "../domains/hosting";

// Imported rather than read with `node:fs`: the contract has no Node types,
// and a computed specifier keeps the file outside `rootDir` out of `tsc`.
const FIXTURE = new URL(
  "../../../../../hosting-runtime/crates/iwh-proto/tests/fixtures/ingest-batch.json",
  import.meta.url,
).href;

describe("the fleet's ingest report", () => {
  it("decodes with HostingIngestBatch, with no key the schema does not name", async () => {
    const json: unknown = (
      (await import(FIXTURE, { with: { type: "json" } })) as { default: unknown }
    ).default;
    const decoded = Schema.decodeUnknownSync(HostingIngestBatch)(json, {
      onExcessProperty: "error",
    });
    expect(decoded.instances?.length).toBeGreaterThan(0);
    expect(decoded.logs?.length).toBeGreaterThan(0);
    // Every value survives the decode: nothing the fleet sends is reshaped.
    expect(Schema.encodeSync(HostingIngestBatch)(decoded)).toEqual(json);
  });
});
