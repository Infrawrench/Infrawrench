/**
 * `POST /api/hosting-ingest`: usage, log lines and instance reports from our
 * own router, its tail Worker and the VM fleet. No session and no org: the
 * credential is the bearer `HOSTING_INGEST_TOKEN`, compared in constant time.
 * Unset, every call is refused, so a server without hosting configured takes
 * nothing. The batch names environments by id and the engine
 * (`ingestHostingBatch`) drops rows for environments it does not know.
 *
 * Postgres only, so it runs on the edge.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { ingestHostingBatch } from "@infrawrench/server-core/hosting/engine";
import { Forbidden, HostingIngestApi } from "@infrawrench/api-contract";
import { makeDomain } from "../../domain";
import { legacy } from "../../legacy";

/** The bearer token, or nothing. */
function bearerOf(header: string | undefined): string {
  return header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/**
 * Whether `presented` is the configured token. Both sides are hashed first so
 * the comparison takes the same time whatever the lengths.
 */
export function hostingIngestAuthorized(
  presented: string,
  expected = process.env.HOSTING_INGEST_TOKEN,
) {
  if (!expected || !presented) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const HostingIngestHandlers = HttpApiBuilder.group(HostingIngestApi, "hostingIngest", (h) =>
  h.handle("ingest", ({ payload, request }) =>
    Effect.gen(function* () {
      if (!hostingIngestAuthorized(bearerOf(request.headers["authorization"]))) {
        return yield* new Forbidden({ error: "Not authorized" });
      }
      yield* legacy(() => ingestHostingBatch(payload));
    }),
  ),
);

export const hostingIngestDomain = makeDomain(
  "hosting-ingest",
  HostingIngestApi,
  HostingIngestHandlers,
);
