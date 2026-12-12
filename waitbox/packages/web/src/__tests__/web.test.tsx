import { describe, expect, it } from "vitest";
import { isWhiteLabelOrAuthPath, redactWaitboxUrl } from "../lib/analytics";
import { createWaitboxAgent, getWaitboxStore, updateWaitboxAgent } from "../lib/store";

describe("@infrawrench/waitbox-web", () => {
  it("isolates White-Label Connect pages from analytics and redacts session/secret URL segments", () => {
    expect(isWhiteLabelOrAuthPath("/s/wbcs_secret_123")).toBe(true);
    expect(isWhiteLabelOrAuthPath("/auth/callback")).toBe(true);
    expect(isWhiteLabelOrAuthPath("/agents")).toBe(false);
    expect(redactWaitboxUrl("https://waitbox.io/s/wbcs_abc?token=123")).toBe(
      "https://waitbox.io/s/[session]",
    );
    expect(redactWaitboxUrl("https://waitbox.io/agents/wb_1/secrets/db_pass?x=1")).toBe(
      "https://waitbox.io/agents/wb_1/secrets/[secret]",
    );
  });

  it("creates an agent in 3 fields and hot-swaps models without losing state", () => {
    const agent = createWaitboxAgent({
      name: "support-bot",
      model: "anthropic/claude-sonnet-4-5",
      systemPrompt: "Be helpful.",
    });
    expect(agent.status).toBe("sleeping");
    updateWaitboxAgent(agent.id, { model: "openai/gpt-5.2" });
    const updated = getWaitboxStore().agents.find((a) => a.id === agent.id);
    expect(updated?.model).toBe("openai/gpt-5.2");
  });
});
