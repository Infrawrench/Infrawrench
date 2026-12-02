// The link preview images' addresses, named in each page's OpenGraph tags
// and answered by `./route.ts`. No renderer here, so the pages can import
// it. Each address carries what decides the card's look, so a cached image
// is never stale under its own URL.

import type { ServerDetails } from "../details";
import { roundedCount } from "./card-text";

export const OG_SIZE = { width: 1200, height: 630 } as const;

/** Answering, answering behind a sign-in, or not answering: the pages' status lamp. */
export function serverState(
  s: Pick<ServerDetails, "status" | "checkStatus" | "authRequired">,
): "up" | "auth" | "down" {
  if (s.status === "unreachable" || s.checkStatus === "down" || s.checkStatus === "gone")
    return "down";
  return s.authRequired ? "auth" : "up";
}

export function homeImagePath(stats: { servers: number; tools: number }): string {
  return `/og/home.png?v=${roundedCount(stats.servers).text.replace(/,/g, "")}-${roundedCount(stats.tools).text.replace(/,/g, "")}`;
}

export function serverImagePath(s: ServerDetails): string {
  const version = [s.checkedAt ?? s.probedAt ?? s.firstSeenAt, s.tools.length]
    .map((n) => n.toString(36))
    .join("-");
  return `/og/server/${s.id}.png?v=${version}`;
}

/** Long queries are cut, so the cache holds a bounded set of search cards. */
export function searchImagePath(query: string): string {
  return `/og/search.png?q=${encodeURIComponent(query.trim().slice(0, 120))}`;
}
