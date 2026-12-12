import { describe, expect, it } from "vitest";
import { isWhiteLabelOrAuthPath, redactWakeboxUrl } from "../lib/analytics";
import { createWakeboxAgent, getWakeboxStore, updateWakeboxAgent } from "../lib/store";

describe("@infrawrench/wakebox-web", () => {
  it("isolates White-Label Connect pages from analytics and redacts session/secret URL segments", () => {
    expect(isWhiteLabelOrAuthPath("/s/wbcs_secret_123")).toBe(true);
    expect(isWhiteLabelOrAuthPath("/auth/callback")).toBe(true);
    expect(isWhiteLabelOrAuthPath("/agents")).toBe(false);
    expect(redactWakeboxUrl("https://wakebox.io/s/wbcs_abc?token=123")).toBe(
      "https://wakebox.io/s/[session]",
    );
    expect(redactWakeboxUrl("https://wakebox.io/agents/wb_1/secrets/db_pass?x=1")).toBe(
      "https://wakebox.io/agents/wb_1/secrets/[secret]",
    );
  });

  it("creates an agent in 3 fields and hot-swaps models without losing state", () => {
    const agent = createWakeboxAgent({
      name: "support-bot",
      model: "anthropic/claude-sonnet-5-5",
      systemPrompt: "Be helpful.",
    });
    expect(agent.status).toBe("sleeping");
    updateWakeboxAgent(agent.id, { model: "openai/gpt-6.3-astra" });
    const updated = getWakeboxStore().agents.find((a) => a.id === agent.id);
    expect(updated?.model).toBe("openai/gpt-6.3-astra");
  });
});
