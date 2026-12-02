// A secret value from stdin, never from argv (which lands in shell history)
// and never echoed: `leaks rotate --value-stdin` and `hosting env set --secret`
// read their values with it.

/**
 * Read a secret from stdin. Piped input is read to EOF; at a terminal the
 * value is typed with echo off (raw mode), so it is never shown on screen
 * either, after `prompt` on stderr. Surrounding whitespace is dropped: a
 * trailing newline from `echo` or a paste is never part of a secret. `null`
 * is Ctrl-C.
 */
export async function readSecretFromStdin(
  prompt = "New value (input hidden, Enter to finish): ",
): Promise<string | null> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  process.stderr.write(prompt);
  const typed = await new Promise<string | null>((resolve) => {
    let buf = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    const done = (value: string | null): void => {
      stdin.off("data", onData);
      stdin.setRawMode?.(wasRaw ?? false);
      stdin.pause();
      process.stderr.write("\n");
      resolve(value);
    };
    function onData(data: Buffer): void {
      for (const ch of data.toString("utf8")) {
        if (ch === "\u0003") return done(null);
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return done(buf);
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else buf += ch;
      }
    }
    stdin.on("data", onData);
  });
  return typed === null ? null : typed.trim();
}
