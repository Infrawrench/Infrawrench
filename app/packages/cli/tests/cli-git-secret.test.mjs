import { describe, expect, it } from "vitest";
import { forgeOf as decode } from "@cli/secrets/forge.ts";
import {
  pktContent as packets,
  pktReader as readerFor,
  pktText as packet,
  readPacket,
} from "@cli/secrets/pkt_line.ts";
import { services } from "@cli/common.ts";
import { plain, unwrap } from "./bindings.mjs";
const forgeOf = (url) => plain(decode(url));
const pktText = (line) => Buffer.from(packet(line).base64(), "base64");
const pktContent = (bytes) =>
  packets(services(bytes)).map((item) => Buffer.from(item.base64(), "base64"));
const FLUSH = null;
function pktReader(stream) {
  const source = readerFor(services(stream));
  return {
    async read() {
      const packet = unwrap(await readPacket(source));
      return packet.kind === "flush"
        ? null
        : packet.kind === "eof"
          ? undefined
          : Buffer.from(packet.data.base64(), "base64");
    },
  };
}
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
    expect(new TextDecoder().decode(await reader.read())).toBe("command=clean\n");
    expect((await reader.read()).length).toBe(65516);
    expect((await reader.read()).length).toBe(70_000 - 65516);
    expect(await reader.read()).toBe(FLUSH);
    expect(await reader.read()).toBeUndefined();
  });
});
