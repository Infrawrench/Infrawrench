import assert from "node:assert/strict";
import test from "node:test";
import { classifyAsset } from "../src/lib/github.ts";

test("standalone CLI packages never occupy the Debian desktop download slots", () => {
  for (const [arch, key] of [
    ["amd64", "linux-x64-deb"],
    ["arm64", "linux-arm64-deb"],
  ]) {
    assert.equal(classifyAsset(`infrawrench-cli_3.0.0_${arch}.deb`), null);
    assert.equal(classifyAsset(`Infrawrench_3.0.0_${arch}.deb`), key);
  }
});
