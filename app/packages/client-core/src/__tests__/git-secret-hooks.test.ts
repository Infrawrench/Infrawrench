import { describe, expect, it } from "vitest";
import { gitSecretConfig, gitSecretHookBlock, withGitSecretHook } from "../git-secret-hooks";

describe("git secret hooks", () => {
  it("creates, updates and appends the block without clobbering a foreign hook", () => {
    const block = gitSecretHookBlock("infrawrench");
    const created = withGitSecretHook(null, block);
    expect(created.change).toBe("created");
    expect(withGitSecretHook(created.text, block).change).toBe("unchanged");
    expect(withGitSecretHook(created.text, gitSecretHookBlock("/opt/iw")).change).toBe("updated");
    const foreign = "#!/bin/sh\nnpm test\n";
    const appended = withGitSecretHook(foreign, block);
    expect(appended.change).toBe("appended");
    expect(appended.text.startsWith(foreign)).toBe(true);
    expect(block).toContain(`'infrawrench' git secret pre-push "$@"`);
  });

  it("never makes a checkout fail for want of the filter", () => {
    expect(new Map(gitSecretConfig("infrawrench")).get("filter.iwsecret.required")).toBe("false");
  });
});
