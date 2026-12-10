import { describe, expect, it } from "vitest";
import { type BuiltHostingArtifact, wrapArtifactWithNativeRoutes } from "../build";

describe("wrapArtifactWithNativeRoutes", () => {
  const base: BuiltHostingArtifact = {
    mainModule: "index.js",
    compatibilityDate: "2025-02-01",
    compatibilityFlags: ["nodejs_compat"],
    modules: [
      {
        name: "index.js",
        contentBase64: btoa("export default { fetch() { return new Response('ok'); } };"),
        contentType: "application/javascript+module",
      },
    ],
    summary: "1 Worker module(s) (main: index.js)",
  };

  it("leaves the artifact untouched when nativeRoutes is empty", () => {
    expect(wrapArtifactWithNativeRoutes(base, "abc123", [])).toBe(base);
  });

  it("prepends an entry wrapper that delegates non-native routes to the real app module", () => {
    const wrapped = wrapArtifactWithNativeRoutes(base, "abc123", ["/api/pdf/*"]);
    expect(wrapped.mainModule).toBe("__ombud_entry.js");
    expect(wrapped.modules).toHaveLength(2);
    expect(wrapped.modules[0]!.name).toBe("__ombud_entry.js");
    const source = atob(wrapped.modules[0]!.contentBase64);
    expect(source).toContain('import app from "./index.js"');
    expect(source).toContain('"/api/pdf/*"');
    expect(source).toContain("return app.fetch(request, env, ctx)");
  });
});
