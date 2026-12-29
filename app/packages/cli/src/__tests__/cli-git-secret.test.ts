import { describe, expect, it } from "vitest";
import { forgeOf } from "../cli/git-secret/repo";
import { FLUSH, pktContent, pktReader, pktText } from "../cli/git-secret/pkt-line";

describe("git secret helpers", () => {
  it("finds the forge repository in any remote URL", () => {
    const want = {
      origin: "https://ombud.io",
      host: "ombud.io",
      owner: "Acme",
      name: "infra",
    };
    expect(forgeOf("https://ombud.io/Acme/infra.git")).toEqual(want);
    expect(forgeOf("https://www.ombud.io/Acme/infra.git")).toEqual(want);
    expect(forgeOf("git@ssh.ombud.io:Acme/infra.git")).toEqual(want);
    expect(forgeOf("ssh://git@ssh.ombud.io:22/Acme/infra")).toEqual(want);
    expect(forgeOf("https://git.infrawrench.com/Acme/infra.git")).toEqual(want);
    expect(forgeOf("git@git.infrawrench.com:Acme/infra.git")).toEqual(want);
    expect(forgeOf("git@ssh.git.infrawrench.com:Acme/infra.git")).toEqual(want);
    expect(forgeOf("ssh://git@ssh.git.infrawrench.com:22/Acme/infra")).toEqual(want);
    expect(forgeOf("http://localhost:8787/Acme/infra.git")).toEqual({
      origin: "http://localhost:8787",
      host: "localhost:8787",
      owner: "Acme",
      name: "infra",
    });
    expect(forgeOf("https://ombud.io/Acme")).toBeNull();
    expect(forgeOf("/local/path/repo.git")).toBeNull();
  });

  it("reads and writes pkt-lines, splitting content at the largest payload", async () => {
    const big = new Uint8Array(70_000).fill(65);
    const bytes = [pktText("command=clean"), ...pktContent(big)];
    async function* source() {
      for (const chunk of bytes)
        for (let i = 0; i < chunk.length; i += 7) yield chunk.subarray(i, i + 7);
    }
    const reader = pktReader(source());
    expect(new TextDecoder().decode((await reader.read())!)).toBe("command=clean\n");
    expect(((await reader.read()) as Uint8Array).length).toBe(65516);
    expect(((await reader.read()) as Uint8Array).length).toBe(70_000 - 65516);
    expect(await reader.read()).toBe(FLUSH);
    expect(await reader.read()).toBeUndefined();
  });
});
