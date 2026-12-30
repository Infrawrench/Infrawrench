/** Keep downloads on the same origin and pinned to the release that supplied the feed. */
export function rewriteUpdateFeed(original: string, tag: string): string {
  const prefix = `../download/${tag}/`;
  return original.replace(
    /^(\s*-?\s*(?:url|path):\s*)(\S.*)$/gm,
    (_match, head: string, value: string) => `${head}${prefix}${value.trim()}`,
  );
}
