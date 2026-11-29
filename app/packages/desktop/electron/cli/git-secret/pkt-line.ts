// pkt-lines (`gitprotocol-common`), as Git's long-running filter protocol
// speaks them over the filter's stdin and stdout: four hex digits of length
// (which count themselves), then the payload; `0000` is a flush. A payload
// is at most 65516 bytes.

export const MAX_PKT_PAYLOAD = 65516;

/** A flush packet, as `read` answers it. */
export const FLUSH = null;

export interface PktSource {
  /** The next packet's payload, `FLUSH` for `0000`, or `undefined` at the end of the input. */
  read(): Promise<Uint8Array | null | undefined>;
}

/** Packets from a byte stream (the filter's stdin). */
export function pktReader(input: AsyncIterable<Uint8Array>): PktSource {
  const iterator = input[Symbol.asyncIterator]();
  let buffer = new Uint8Array(0);
  let done = false;
  const fill = async (bytes: number): Promise<boolean> => {
    while (buffer.length < bytes && !done) {
      const next = await iterator.next();
      if (next.done) {
        done = true;
        break;
      }
      const joined = new Uint8Array(buffer.length + next.value.length);
      joined.set(buffer);
      joined.set(next.value, buffer.length);
      buffer = joined;
    }
    return buffer.length >= bytes;
  };
  return {
    async read() {
      if (!(await fill(4))) {
        if (buffer.length === 0) return undefined;
        throw new Error("the input ended inside a pkt-line");
      }
      const length = Number.parseInt(new TextDecoder().decode(buffer.subarray(0, 4)), 16);
      if (
        !Number.isInteger(length) ||
        (length !== 0 && length < 4) ||
        length > MAX_PKT_PAYLOAD + 4
      ) {
        throw new Error("not a pkt-line");
      }
      if (length === 0) {
        buffer = buffer.subarray(4);
        return FLUSH;
      }
      if (!(await fill(length))) throw new Error("the input ended inside a pkt-line");
      const payload = buffer.slice(4, length);
      buffer = buffer.subarray(length);
      return payload;
    },
  };
}

const hex4 = (n: number): string => n.toString(16).padStart(4, "0");

/** One text packet, with its newline. */
export function pktText(line: string): Uint8Array {
  const body = new TextEncoder().encode(`${line}\n`);
  return pktData(body);
}

export function pktData(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 4);
  out.set(new TextEncoder().encode(hex4(body.length + 4)));
  out.set(body, 4);
  return out;
}

export const PKT_FLUSH = new TextEncoder().encode("0000");

/** Content as packets of at most the largest payload, then a flush. */
export function pktContent(content: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < content.length; at += MAX_PKT_PAYLOAD) {
    out.push(pktData(content.subarray(at, at + MAX_PKT_PAYLOAD)));
  }
  out.push(PKT_FLUSH);
  return out;
}

/** A text packet's line, without its newline. */
export const lineOf = (payload: Uint8Array): string =>
  new TextDecoder().decode(payload).replace(/\n$/, "");

/** `key=value` lines up to a flush. Undefined at the end of the input. */
export async function readKeyValues(source: PktSource): Promise<Map<string, string> | undefined> {
  const out = new Map<string, string>();
  for (;;) {
    const packet = await source.read();
    if (packet === undefined) return out.size === 0 ? undefined : out;
    if (packet === FLUSH) return out;
    const line = lineOf(packet);
    const eq = line.indexOf("=");
    if (eq > 0) out.set(line.slice(0, eq), line.slice(eq + 1));
  }
}

/** Content packets up to a flush. */
export async function readContent(source: PktSource, limit: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const packet = await source.read();
    if (packet === undefined) throw new Error("the input ended inside a file");
    if (packet === FLUSH) break;
    size += packet.length;
    if (size > limit) throw new Error("file too large");
    parts.push(packet);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
