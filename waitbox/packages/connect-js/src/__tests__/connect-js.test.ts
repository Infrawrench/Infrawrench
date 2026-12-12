// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { CONNECT_MESSAGE_TYPE, openWaitboxConnect } from "../index";

describe("@waitbox/connect-js", () => {
  it("opens a popup and accepts only origin-verified postMessage completions", async () => {
    const fakePopup = { closed: false } as unknown as Window;
    const openSpy = vi.spyOn(window, "open").mockReturnValue(fakePopup);

    const promise = openWaitboxConnect({
      sessionUrl: "https://connect.acme.dev/s/wbcs_123",
      embedToken: "wbet_abc",
    });

    // Message from wrong origin MUST be ignored
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://evil.example.com",
        data: { type: CONNECT_MESSAGE_TYPE, repo: { bindingId: "spoof" } },
      }),
    );

    // Origin-matched completion resolves cleanly
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://connect.acme.dev",
        data: {
          type: CONNECT_MESSAGE_TYPE,
          repo: {
            bindingId: "wbrepo_1",
            connectionId: "wbgit_1",
            provider: "github",
            repoOwner: "acme",
            repoName: "platform",
            defaultBranch: "main",
            targetPath: "/workspace/platform",
            permissions: "write_branch",
          },
        },
      }),
    );

    const outcome = await promise;
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      status: "connected",
      repo: { bindingId: "wbrepo_1", repoOwner: "acme", repoName: "platform" },
    });
    openSpy.mockRestore();
  });
});
