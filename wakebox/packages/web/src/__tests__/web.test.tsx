import { describe, expect, it } from "vitest";
import { isWhiteLabelOrAuthPath, redactWakeboxUrl } from "../lib/analytics";

describe("@infrawrench/wakebox-web", () => {
  it("isolates White-Label Connect pages from analytics and redacts session/secret URL segments", () => {
    expect(isWhiteLabelOrAuthPath("/s/wbcs_secret_123")).toBe(true);
    expect(isWhiteLabelOrAuthPath("/auth/callback")).toBe(true);
    expect(isWhiteLabelOrAuthPath("/machines")).toBe(false);
    expect(redactWakeboxUrl("https://wakebox.io/s/wbcs_abc?token=123")).toBe(
      "https://wakebox.io/s/[session]",
    );
    expect(redactWakeboxUrl("https://wakebox.io/machines/wb_1/secrets/db_pass?x=1")).toBe(
      "https://wakebox.io/machines/wb_1/secrets/[secret]",
    );
  });
});
