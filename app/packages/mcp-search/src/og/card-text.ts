// Text the cards and their addresses agree on.

/** "over 1,200": counts rounded down to a hundred, so a card stays the same while they creep up. */
export function roundedCount(n: number): { text: string; over: boolean } {
  if (n < 100) return { text: n.toLocaleString("en-US"), over: false };
  return { text: (Math.floor(n / 100) * 100).toLocaleString("en-US"), over: n % 100 !== 0 };
}
