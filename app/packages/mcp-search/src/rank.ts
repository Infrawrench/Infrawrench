// FairRank: PageRank, made fair. The /about page explains it to people; the
// rules, and the reason for each:
//
// 1. Votes are counted between owners, not servers. A link is one owner's
//    server naming another owner's server (in its card, provider details,
//    instructions or tool descriptions). The graph's nodes are owners
//    (registrable domains), and an owner votes for another owner once,
//    however many of its servers or sentences name it. Publishing ten
//    endpoints, or repeating a name, buys nothing.
// 2. Nobody votes for themselves: same-owner links are dropped before they
//    are stored.
// 3. Everyone starts equal: the random jump lands on every owner with the
//    same probability, so a newcomer with no inbound links has the same
//    floor as an incumbent with none.
// 4. Reputation is a minority of the score. Authority is 20% of a server's
//    quality, the rest is what every server can earn on its own: staying up,
//    describing its tools and parameters, and saying who runs it.
// 5. Relevance comes first. Quality only moves a result within 30% of its
//    relevance, so a well-linked server never outranks a better match.
// 6. Newcomers get a boost for their first two weeks (and the NEW badge),
//    and no owner takes more than two places on a results page. The servers
//    MCPNow knew in the catalogue's own first two weeks are where it started,
//    not newcomers, so none of them is new (`newCutoff`).
// 7. Requiring sign-in is not a demerit: servers we cannot list the tools of
//    score neutral on documentation, not zero.

export const DAMPING = 0.85;
export const NEW_FOR_MS = 14 * 24 * 60 * 60 * 1000;
export const NEW_BOOST = 0.05;
export const PER_OWNER_PER_PAGE = 2;

/** PageRank over owners with uniform teleport; returns 0..1 per owner (log-scaled). */
export function ownerAuthority(
  owners: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>,
  iterations = 60,
): Map<string, number> {
  const ids = [...new Set(owners)];
  const n = ids.length;
  const result = new Map<string, number>();
  if (n === 0) return result;
  const index = new Map(ids.map((id, i) => [id, i]));
  const out: number[][] = ids.map(() => []);
  const seen = new Set<string>();
  for (const [from, to] of edges) {
    if (from === to) continue;
    const a = index.get(from);
    const b = index.get(to);
    if (a === undefined || b === undefined) continue;
    const key = `${a}>${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out[a]?.push(b);
  }
  let rank = new Array<number>(n).fill(1 / n);
  for (let iter = 0; iter < iterations; iter++) {
    const next = new Array<number>(n).fill(0);
    let dangling = 0;
    for (let i = 0; i < n; i++) {
      const targets = out[i] ?? [];
      const r = rank[i] ?? 0;
      if (targets.length === 0) {
        dangling += r;
        continue;
      }
      const share = r / targets.length;
      for (const t of targets) next[t] = (next[t] ?? 0) + share;
    }
    let delta = 0;
    for (let i = 0; i < n; i++) {
      const v = (1 - DAMPING) / n + DAMPING * ((next[i] ?? 0) + dangling / n);
      delta += Math.abs(v - (rank[i] ?? 0));
      next[i] = v;
    }
    rank = next;
    if (delta < 1e-10) break;
  }
  // Raw PageRank is heavy-tailed. Log-scale against the floor (1/n is what an
  // owner with no votes converges near) so a few votes matter and a pile of
  // them does not run away.
  const max = Math.max(...rank);
  const scale = (r: number) => Math.log1p(n * r) / Math.log1p(n * max);
  for (let i = 0; i < n; i++) {
    const id = ids[i];
    if (id !== undefined) result.set(id, max > 0 ? scale(rank[i] ?? 0) : 0);
  }
  // With no links at all everyone is equal; say so with a neutral value
  // rather than everyone at 1.
  if (seen.size === 0) for (const id of ids) result.set(id, 0.5);
  return result;
}

export interface QualityInput {
  /** Share of our checks that found it up, or null before the first. */
  uptime: number | null;
  /** null when the tools could not be listed (sign-in required, say). */
  tools: { count: number; described: number; params: number; describedParams: number } | null;
  /** How many of website, documentation, privacy, terms and support it names. */
  providerFields: number;
  card: "same-origin" | "elsewhere" | "none";
  authority: number;
}

export function quality(input: QualityInput): number {
  const uptime = input.uptime ?? 0.5;
  let docs = 0.5;
  if (input.tools && input.tools.count > 0) {
    const toolShare = input.tools.described / input.tools.count;
    const paramShare =
      input.tools.params > 0 ? input.tools.describedParams / input.tools.params : toolShare;
    docs = 0.6 * toolShare + 0.4 * paramShare;
  } else if (input.tools && input.tools.count === 0) {
    docs = 0.25;
  }
  const provider = Math.min(input.providerFields, 5) / 5;
  const card = input.card === "same-origin" ? 1 : input.card === "elsewhere" ? 0.5 : 0;
  const q = 0.35 * uptime + 0.25 * docs + 0.1 * provider + 0.1 * card + 0.2 * input.authority;
  return Math.round(Math.min(1, Math.max(0, q)) * 1000) / 1000;
}

export interface Rankable {
  id: string;
  owner: string;
  relevance: number;
  quality: number;
  isNew: boolean;
  down: boolean;
}

/** Final order: relevance first, quality within 30% of it, newcomers boosted. */
export function score(item: Rankable): number {
  let s = item.relevance * (0.7 + 0.3 * item.quality) + (item.isNew ? NEW_BOOST : 0);
  if (item.down) s *= 0.5;
  return s;
}

/**
 * Sorts by score, then keeps any one owner to `PER_OWNER_PER_PAGE` places per
 * page of `pageSize` by pushing its extras behind everyone else.
 */
export function order<T extends Rankable>(items: T[], pageSize = 10): T[] {
  const sorted = [...items].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
  const result: T[] = [];
  let pending = sorted;
  while (pending.length > 0) {
    const page: T[] = [];
    const rest: T[] = [];
    const perOwner = new Map<string, number>();
    for (const item of pending) {
      const used = perOwner.get(item.owner) ?? 0;
      if (page.length < pageSize && used < PER_OWNER_PER_PAGE) {
        page.push(item);
        perOwner.set(item.owner, used + 1);
      } else {
        rest.push(item);
      }
    }
    // A page that one owner fills on its own (everything left is theirs)
    // takes them anyway rather than looping forever.
    if (page.length === 0) {
      result.push(...rest);
      break;
    }
    result.push(...page);
    pending = rest;
  }
  return result;
}

/**
 * A server first seen after this is new: within the last two weeks, and not
 * in the catalogue's own first two weeks (`catalogueStart` is the earliest
 * first sighting), which is MCPNow filling up rather than servers arriving.
 */
export const newCutoff = (now: number, catalogueStart: number) =>
  Math.max(now - NEW_FOR_MS, catalogueStart + NEW_FOR_MS);

export const isNew = (firstSeenAt: number, cutoff: number) => firstSeenAt > cutoff;
