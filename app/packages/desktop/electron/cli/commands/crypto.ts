// `infrawrench crypto`: quantum readiness. Where RSA, Diffie-Hellman and
// elliptic-curve cryptography is used, which a large quantum computer
// breaks, and what has already moved to hybrid or post-quantum algorithms.
//
// Two halves, and they do not need each other:
//   - cloud (`crypto`, `summary`, `cbom`, `dismiss`, `restore`, `endpoints`):
//     the organization's inventory, the same `/crypto` endpoints the web and
//     desktop Quantum readiness tab renders. Computed on the server from
//     synced resources, held keys and stored endpoint probes.
//   - local (`scan`, `probe`): this machine. `scan` runs the scanner the
//     forge runs over a working tree on disk; `probe` connects to a TLS or
//     SSH endpoint from here, so it reaches internal hosts the cloud prober
//     refuses. Neither signs in, sends anything to Infrawrench, or needs the
//     desktop app, so both are in the standalone CLI.
//
// The response schemas are checked against `@infrawrench/client-core` by
// `wire`, so a server-side change breaks the CLI's build instead of its
// output. Every server enum (a status, a source, a location kind) is decoded
// as a string: the CLI ships behind the server, and a value it has no colour
// for still renders.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DateTime, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import type {
  CryptoAsset,
  CryptoAssetListResponse,
  CryptoDismissal,
  CryptoEndpoint,
  CryptoEndpointListResponse,
  CryptoEndpointStatus,
  CryptoProbeErrorClass,
  CryptoSummaryResponse,
  QuantumStatus,
} from "@infrawrench/client-core" with { "resolution-mode": "import" };
import { createLocalProbeTransport } from "../crypto/probe-local";
import { scanCryptoTree } from "../crypto/scan-tree";
import { CloudApi, currentOrg, decodeBody } from "../effect/cloud-api";
import { CliExit, CliFailure, CliUsageError } from "../effect/errors";
import { destination, destinationOf, writeOrPrint } from "../effect/file-flags";
import * as Print from "../effect/print";
import { boundedInt, limit } from "../effect/range-flags";
import { CliSession } from "../effect/session";
import { reason, status } from "../effect/triage-flags";
import { spreadBody, wire } from "../effect/wire";
import { formatBytes, formatChangeTime } from "../format";
import { c, safe, type Column } from "../output";

type Core = typeof import("@infrawrench/client-core", { with: { "resolution-mode": "import" } });
const loadCore = Effect.promise((): Promise<Core> => import("@infrawrench/client-core"));

/* ------------------------------------------------------------------ *
 * What both halves render
 * ------------------------------------------------------------------ */

/** Worst first: what has to migrate, what could not be read, what already moved. */
const STATUS_ORDER = [
  "vulnerable",
  "unknown",
  "hybrid",
  "pq",
  "not-affected",
] as const satisfies readonly QuantumStatus[];

const plain = (s: string) => s;

/** Terminal tone per status. A status this build does not know renders uncoloured. */
const STATUS_COLOR: Partial<Record<string, (s: string) => string>> = {
  vulnerable: c.red,
  unknown: c.yellow,
  hybrid: c.green,
  pq: c.green,
  "not-affected": c.dim,
} satisfies Record<QuantumStatus, (s: string) => string>;

const ENDPOINT_COLOR: Partial<Record<string, (s: string) => string>> = {
  vulnerable: c.red,
  unknown: c.yellow,
  hybrid: c.green,
  pq: c.green,
  unreachable: c.yellow,
  "not-probed": c.dim,
} satisfies Record<CryptoEndpointStatus, (s: string) => string>;

const paintStatus = (value: string) => (STATUS_COLOR[value] ?? plain)(safe(value));
const paintEndpoint = (value: string) => (ENDPOINT_COLOR[value] ?? plain)(safe(value));

/** `P1` to `P4`: 1 is key exchange and encryption, the most urgent. */
const priorityCell = (priority: number) =>
  priority === 1 ? c.bold(`P${priority}`) : priority >= 4 ? c.dim(`P${priority}`) : `P${priority}`;

/** `3 vulnerable · 1 unknown`, worst first, zero buckets left out. */
function statusTally(byStatus: Readonly<Record<string, number>>): string {
  const known = new Set<string>(STATUS_ORDER);
  const names = [...STATUS_ORDER, ...Object.keys(byStatus).filter((name) => !known.has(name))];
  return names
    .filter((name) => (byStatus[name] ?? 0) > 0)
    .map((name) => (STATUS_COLOR[name] ?? plain)(`${byStatus[name]} ${safe(name)}`))
    .join(c.dim(" · "));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every cloud command: the inventory is the organization's, not this machine's. */
const cloudOnly = Effect.gen(function* () {
  const session = yield* CliSession;
  if (session.local) {
    return yield* new CliFailure({
      message:
        "The cryptography inventory lives in Infrawrench Cloud. Drop --local. " +
        "`crypto scan` and `crypto probe` run on this machine either way.",
    });
  }
});

/* ------------------------------------------------------------------ *
 * Cloud: the inventory
 * ------------------------------------------------------------------ */

const Counts = Schema.Struct({
  total: Schema.Finite,
  byStatus: Schema.Record(Schema.String, Schema.Finite),
  byPriority: Schema.Record(Schema.String, Schema.Finite),
  bySource: Schema.Record(Schema.String, Schema.Finite),
});

/** Every location kind's fields, all optional: a kind a newer server adds still decodes. */
const Location = Schema.Struct({
  kind: Schema.String,
  pluginId: Schema.optional(Schema.String),
  resourceTypeId: Schema.optional(Schema.String),
  resourceId: Schema.optional(Schema.String),
  field: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Finite),
  protocol: Schema.optional(Schema.String),
  store: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Finite),
});
type Location = typeof Location.Type;

const Dismissal = Schema.Struct({
  assetKey: Schema.String,
  dismissedAt: Schema.String,
  dismissedBy: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});

const Asset = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  source: Schema.String,
  status: Schema.String,
  priority: Schema.Finite,
  usage: Schema.String,
  location: Location,
  dismissal: Schema.optional(Dismissal),
});
type Asset = typeof Asset.Type;

const AssetList = wire<CryptoAssetListResponse>()(
  Schema.Struct({ assets: Schema.Array(Asset), totalCount: Schema.Finite, counts: Counts }),
);

const Summary = wire<CryptoSummaryResponse>()(
  Schema.Struct({
    counts: Counts,
    dismissedCount: Schema.Finite,
    endpoints: Schema.Struct({
      total: Schema.Finite,
      byStatus: Schema.Record(Schema.String, Schema.Finite),
      discoveredOmitted: Schema.Finite,
    }),
    probingEnabled: Schema.Boolean,
    timeline: Schema.Struct({
      nist: Schema.Struct({
        source: Schema.Struct({ name: Schema.String }),
        deprecatedAfter: Schema.Finite,
        disallowedAfter: Schema.Finite,
      }),
    }),
  }),
);
type Summary = typeof Summary.Type;

/** Where an asset is, in one cell. */
function locationCell(location: Location): string {
  switch (location.kind) {
    case "resource": {
      const name = safe(location.displayName ?? location.resourceId);
      const field = location.field ? ` · ${safe(location.field)}` : "";
      return `${name} ${c.dim(`${safe(location.pluginId)} ${safe(location.resourceTypeId)}${field}`)}`;
    }
    case "endpoint":
      return `${safe(location.host)}:${location.port ?? ""} ${c.dim(safe(location.protocol))}`;
    case "held-key":
      return `${safe(location.label ?? location.id)} ${c.dim(safe(location.store))}`;
    case "file":
      return `${safe(location.path)}:${location.line ?? ""}`;
    default:
      return c.dim(safe(location.kind));
  }
}

/** The dated line under every listing: what the statuses are read against. */
const timelineLine = (summary: Summary) => {
  const { nist } = summary.timeline;
  return c.dim(
    `${safe(nist.source.name)}: quantum-vulnerable algorithms are deprecated after ${nist.deprecatedAfter} and disallowed after ${nist.disallowedAfter}.`,
  );
};

const listFlags = {
  status: status({
    description: "Only assets of this status",
    metavar: STATUS_ORDER.join("|"),
  }),
  priority: boundedInt("priority", 1, 4).pipe(
    Flag.withMetavar("1-4"),
    Flag.withDescription("Only assets of this priority (1: key exchange and encryption)"),
    Flag.optional,
  ),
  source: Flag.String("source").pipe(
    Flag.withMetavar("infrastructure|endpoint|held-key"),
    Flag.withDescription("Only assets from this source"),
    Flag.optional,
  ),
  dismissed: Flag.Boolean("dismissed").pipe(
    Flag.withDescription("List the dismissed assets in place of the live ones"),
    Flag.withDefault(false),
    Flag.withoutNegation,
  ),
  limit,
};

/** `infrawrench crypto`: the inventory, most urgent first, under its summary. */
const listInventory = Effect.fn("crypto.list")(function* (input: {
  readonly status: Option.Option<string>;
  readonly priority: Option.Option<number>;
  readonly source: Option.Option<string>;
  readonly dismissed: boolean;
  readonly limit: Option.Option<number>;
}) {
  yield* cloudOnly;
  const session = yield* CliSession;
  const api = yield* CloudApi;
  const org = yield* currentOrg;

  // Filters go to the server as typed: it is the one that knows the values.
  const query = new URLSearchParams();
  if (Option.isSome(input.status)) query.set("status", input.status.value);
  if (Option.isSome(input.priority)) query.set("priority", String(input.priority.value));
  if (Option.isSome(input.source)) query.set("source", input.source.value);
  if (input.dismissed) query.set("dismissed", "true");
  query.set("limit", String(Option.getOrElse(input.limit, () => 100)));
  const assetsPath = `/crypto/assets?${query.toString()}`;

  const [summaryBody, assetsBody] = yield* Effect.all(
    [api.json(org.id, "/crypto"), api.json(org.id, assetsPath)],
    { concurrency: 2 },
  );
  if (session.output === "json") {
    return yield* Print.json(
      yield* spreadBody({ org: org.id, summary: summaryBody }, assetsBody, assetsPath),
    );
  }
  const summary = yield* decodeBody(Summary, "/crypto")(summaryBody);
  const list = yield* decodeBody(AssetList, assetsPath)(assetsBody);

  const tally = statusTally(summary.counts.byStatus);
  yield* Print.line(
    `${c.bold(safe(org.displayName))} ${c.dim(`· ${plural(summary.counts.total, "asset")}`)}${tally ? `  ${tally}` : ""}`,
  );
  yield* Print.line(timelineLine(summary));
  yield* Print.line();

  if (list.assets.length === 0) {
    yield* Print.line(
      c.dim(
        input.dismissed
          ? "No dismissed assets match."
          : summary.counts.total === 0
            ? "Nothing inventoried yet. Assets appear when a synced resource states an algorithm (a KMS key, a certificate, a TLS policy), when an endpoint is probed, or for a key Infrawrench holds."
            : "No assets match these filters.",
      ),
    );
  } else {
    const columns: Column<Asset>[] = [
      { header: "", value: (a) => priorityCell(a.priority) },
      { header: "status", value: (a) => paintStatus(a.status) },
      { header: "algorithm", value: (a) => safe(a.label) },
      { header: "usage", value: (a) => c.dim(safe(a.usage)) },
      { header: "where", value: (a) => locationCell(a.location) },
      { header: "key", value: (a) => c.dim(safe(a.key)) },
    ];
    if (input.dismissed) {
      columns.push({
        header: "accepted",
        value: (a) =>
          c.dim(
            [a.dismissal?.dismissedAt.slice(0, 10), a.dismissal?.dismissedBy, a.dismissal?.reason]
              .filter((part): part is string => Boolean(part))
              .map(safe)
              .join(" · "),
          ),
      });
    }
    yield* Print.table(list.assets, columns);
    if (list.totalCount > list.assets.length) {
      yield* Print.line();
      yield* Print.line(
        c.dim(`Showing ${list.assets.length} of ${list.totalCount}. Raise --limit for the rest.`),
      );
    }
  }

  yield* Print.line();
  yield* Print.line(
    c.dim(
      `${summary.dismissedCount > 0 ? `${plural(summary.dismissedCount, "asset")} dismissed as accepted (--dismissed lists them). ` : ""}` +
        "Computed from already-synced fields and stored probes. No provider was contacted. " +
        "`crypto dismiss <key>` accepts one; `crypto scan` reads code on this machine.",
    ),
  );
});

/** `infrawrench crypto summary`: the counts, without the rows. */
const summaryCommand = Command.make(
  "summary",
  {},
  Effect.fn("crypto.summary")(function* () {
    yield* cloudOnly;
    const session = yield* CliSession;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    const body = yield* api.json(org.id, "/crypto");
    if (session.output === "json") {
      return yield* Print.json(yield* spreadBody({ org: org.id }, body, "/crypto"));
    }
    const summary = yield* decodeBody(Summary, "/crypto")(body);
    const { counts, endpoints } = summary;

    yield* Print.line(
      `${c.bold(safe(org.displayName))} ${c.dim(`· ${plural(counts.total, "asset")}`)}`,
    );
    yield* Print.line(timelineLine(summary));
    yield* Print.line();
    const tally = (bucket: Readonly<Record<string, number>>, paint: (name: string) => string) =>
      Object.entries(bucket)
        .map(([name, n]) => `${n} ${paint(name)}`)
        .join(c.dim(" · ")) || c.dim("none");
    yield* Print.keyValues([
      ["status", statusTally(counts.byStatus) || c.dim("none")],
      ["priority", tally(counts.byPriority, (name) => `P${safe(name)}`)],
      ["source", tally(counts.bySource, safe)],
      ["dismissed", String(summary.dismissedCount)],
      [
        "endpoints",
        `${endpoints.total}${endpoints.total > 0 ? `  ${tally(endpoints.byStatus, paintEndpoint)}` : ""}` +
          (endpoints.discoveredOmitted > 0
            ? c.dim(`  (${endpoints.discoveredOmitted} more discovered, past the cap)`)
            : ""),
      ],
      ["probing", summary.probingEnabled ? c.green("on") : c.yellow("off")],
    ]);
  }),
).pipe(Command.withDescription("Counts by status, priority and source, and the endpoints probed"));

/** `infrawrench crypto cbom [--out file]`: the inventory as a CycloneDX CBOM. */
const cbom = Command.make(
  "cbom",
  destination,
  Effect.fn("crypto.cbom")(function* (input) {
    yield* cloudOnly;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    // A CBOM is JSON already, so `--json` changes nothing: the document is
    // the output, written to `--out` or passed to stdout untouched.
    const document = yield* api.text(org.id, "/crypto/cbom");
    yield* writeOrPrint(destinationOf(input), document);
  }),
).pipe(
  Command.withDescription(
    "The organization's cryptography bill of materials (CycloneDX 1.7), dismissed assets included",
  ),
);

const assetKey = Argument.String("assetKey").pipe(
  Argument.withDescription("The asset's key, as `crypto --json` prints it (ca1_...)"),
);

/** `infrawrench crypto dismiss <assetKey> [--reason ...]`. */
const dismiss = Command.make(
  "dismiss",
  { assetKey, reason: reason({ description: "Why the asset is an accepted risk" }) },
  Effect.fn("crypto.dismiss")(function* (input) {
    yield* cloudOnly;
    const session = yield* CliSession;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    const body = yield* api.json(org.id, "/crypto/dismissals", {
      method: "POST",
      body: JSON.stringify({
        assetKey: input.assetKey,
        ...(Option.isSome(input.reason) ? { reason: input.reason.value } : {}),
      }),
    });
    if (session.output === "json") return yield* Print.json({ org: org.id, dismissed: body });
    const dismissal = yield* decodeBody(
      wire<CryptoDismissal>()(Dismissal),
      "/crypto/dismissals",
    )(body);
    yield* Print.line(`${c.bold("Dismissed")} ${safe(dismissal.assetKey)}`);
    yield* Print.line(
      c.dim(
        `Accepted for ${safe(org.displayName)}. It leaves the inventory and its counts until \`crypto restore\`; a rotated key is a new asset.`,
      ),
    );
  }),
).pipe(Command.withDescription("Accept an asset as a known risk"));

/** `infrawrench crypto restore <assetKey>`. */
const restore = Command.make(
  "restore",
  { assetKey },
  Effect.fn("crypto.restore")(function* (input) {
    yield* cloudOnly;
    const session = yield* CliSession;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    const query = new URLSearchParams({ assetKey: input.assetKey });
    yield* api.json(org.id, `/crypto/dismissals?${query.toString()}`, { method: "DELETE" });
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, restored: { assetKey: input.assetKey } });
    }
    yield* Print.line(`${c.bold("Restored")} ${safe(input.assetKey)}`);
    yield* Print.line(c.dim("Back in the inventory and its counts."));
  }),
).pipe(Command.withDescription("Put a dismissed asset back in the inventory"));

/* ------------------------------------------------------------------ *
 * Cloud: the endpoints the organization probes
 * ------------------------------------------------------------------ */

const ENDPOINTS = "/crypto/endpoints";

const Endpoint = Schema.Struct({
  id: Schema.String,
  host: Schema.String,
  port: Schema.Finite,
  protocol: Schema.String,
  origin: Schema.String,
  enabled: Schema.Boolean,
  status: Schema.String,
  latestProbe: Schema.NullOr(
    Schema.Struct({
      checkedAt: Schema.String,
      tlsVersion: Schema.optional(Schema.NullOr(Schema.String)),
      negotiatedGroup: Schema.optional(Schema.NullOr(Schema.String)),
      hybridSupported: Schema.optional(Schema.NullOr(Schema.String)),
      errorClass: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
type Endpoint = typeof Endpoint.Type;

const EndpointRow = wire<CryptoEndpoint>()(Endpoint);

const EndpointList = wire<CryptoEndpointListResponse>()(
  Schema.Struct({
    endpoints: Schema.Array(Endpoint),
    probingEnabled: Schema.Boolean,
    discoveredOmitted: Schema.Finite,
  }),
);

/** `host:port` of a listed or probed endpoint. */
const hostPort = (endpoint: { readonly host: string; readonly port: number }) =>
  `${safe(endpoint.host)}:${endpoint.port}`;

/** What the last probe saw, in one cell. */
function probeCell(endpoint: Endpoint): string {
  const probe = endpoint.latestProbe;
  if (!probe) return c.dim("-");
  if (probe.errorClass && !probe.tlsVersion && !probe.negotiatedGroup) {
    return c.dim(safe(probe.errorClass));
  }
  const parts = [probe.tlsVersion, probe.negotiatedGroup].filter((part): part is string =>
    Boolean(part),
  );
  if (probe.hybridSupported) parts.push(`hybrid: ${probe.hybridSupported}`);
  return parts.map(safe).join(c.dim(" · ")) || c.dim("-");
}

const protocolFlags = {
  ssh: Flag.Boolean("ssh").pipe(
    Flag.withDescription("An SSH endpoint (default port 22) rather than TLS (443)"),
    Flag.withDefault(false),
    Flag.withoutNegation,
  ),
  port: boundedInt("port", 1, 65_535).pipe(
    Flag.withMetavar("n"),
    Flag.withDescription("The port, when the host does not carry one"),
    Flag.optional,
  ),
};

/** `infrawrench crypto endpoints add <host[:port]> [--ssh] [--port n]`. */
const endpointsAdd = Command.make(
  "add",
  {
    host: Argument.String("host[:port]").pipe(
      Argument.withDescription("A hostname, host:port or an https:// URL"),
    ),
    ...protocolFlags,
  },
  Effect.fn("crypto.endpoints.add")(function* (input) {
    yield* cloudOnly;
    const session = yield* CliSession;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    const body = yield* api.json(org.id, ENDPOINTS, {
      method: "POST",
      body: JSON.stringify({
        host: input.host,
        ...(Option.isSome(input.port) ? { port: input.port.value } : {}),
        ...(input.ssh ? { protocol: "ssh" } : {}),
      }),
    });
    if (session.output === "json") return yield* Print.json({ org: org.id, endpoint: body });
    const endpoint = yield* decodeBody(EndpointRow, ENDPOINTS)(body);
    yield* Print.line(
      `${c.bold("Added")} ${hostPort(endpoint)} ${c.dim(`${safe(endpoint.protocol)} · ${safe(endpoint.id)}`)}`,
    );
    yield* Print.line(
      c.dim("It is probed on the next pass; `crypto endpoints` shows what it negotiated."),
    );
  }),
).pipe(Command.withDescription("Add an endpoint for the organization to probe"));

/** `infrawrench crypto endpoints remove <id|host[:port]>`. */
const endpointsRemove = Command.make(
  "remove",
  {
    endpoint: Argument.String("id|host[:port]").pipe(
      Argument.withDescription("The endpoint's id, or its host (with :port when ambiguous)"),
    ),
  },
  Effect.fn("crypto.endpoints.remove")(function* (input) {
    yield* cloudOnly;
    const session = yield* CliSession;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    const { endpoints } = yield* api.decode(EndpointList, org.id, ENDPOINTS);
    const wanted = input.endpoint.trim().toLowerCase();
    const byId = endpoints.filter((e) => e.id === input.endpoint.trim());
    const matches =
      byId.length > 0
        ? byId
        : endpoints.filter(
            (e) =>
              e.host.toLowerCase() === wanted || `${e.host.toLowerCase()}:${e.port}` === wanted,
          );
    const [endpoint] = matches;
    if (!endpoint) {
      return yield* new CliFailure({
        message: `No endpoint matches "${input.endpoint}". Run \`infrawrench crypto endpoints\` to list.`,
      });
    }
    if (matches.length > 1) {
      return yield* new CliFailure({
        message:
          `"${input.endpoint}" matches several endpoints; name one by id or host:port:\n` +
          matches.map((e) => `  ${e.id}  ${e.host}:${e.port} ${e.protocol}`).join("\n"),
      });
    }
    yield* api.json(org.id, `${ENDPOINTS}/${encodeURIComponent(endpoint.id)}`, {
      method: "DELETE",
    });
    const removed = {
      id: endpoint.id,
      host: endpoint.host,
      port: endpoint.port,
      protocol: endpoint.protocol,
    };
    if (session.output === "json") return yield* Print.json({ org: org.id, removed });
    yield* Print.line(
      `${c.bold("Removed")} ${hostPort(endpoint)} ${c.dim(safe(endpoint.protocol))}`,
    );
  }),
).pipe(Command.withDescription("Remove an endpoint that was added by hand"));

/** `infrawrench crypto endpoints`: what is probed, and what each last negotiated. */
const endpointsCommand = Command.make(
  "endpoints",
  {},
  Effect.fn("crypto.endpoints")(function* () {
    yield* cloudOnly;
    const session = yield* CliSession;
    const api = yield* CloudApi;
    const org = yield* currentOrg;
    const body = yield* api.json(org.id, ENDPOINTS);
    if (session.output === "json") {
      return yield* Print.json(yield* spreadBody({ org: org.id }, body, ENDPOINTS));
    }
    const list = yield* decodeBody(EndpointList, ENDPOINTS)(body);

    yield* Print.line(
      `${c.bold(safe(org.displayName))} ${c.dim(`· ${plural(list.endpoints.length, "endpoint")}`)}` +
        (list.probingEnabled ? "" : `  ${c.yellow("probing is off")}`),
    );
    yield* Print.line();
    if (list.endpoints.length === 0) {
      return yield* Print.line(
        c.dim(
          "No endpoints yet. They are discovered from synced resources and the SSH hosts you connect to; add one with `crypto endpoints add <host>`.",
        ),
      );
    }
    yield* Print.table(list.endpoints, [
      {
        header: "status",
        value: (e) => (e.enabled ? paintEndpoint(e.status) : c.dim("disabled")),
      },
      { header: "endpoint", value: (e) => hostPort(e) },
      { header: "protocol", value: (e) => c.dim(safe(e.protocol)) },
      { header: "origin", value: (e) => c.dim(safe(e.origin)) },
      { header: "last probe", value: (e) => probeCell(e) },
      {
        header: "checked",
        value: (e) =>
          e.latestProbe ? c.dim(formatChangeTime(e.latestProbe.checkedAt)) : c.dim("never"),
      },
      { header: "id", value: (e) => c.dim(safe(e.id)) },
    ]);
    if (list.discoveredOmitted > 0) {
      yield* Print.line();
      yield* Print.line(
        c.dim(
          `${list.discoveredOmitted} more discovered endpoints are past the cap and are not probed.`,
        ),
      );
    }
    yield* Print.line();
    yield* Print.line(
      c.dim(
        "Probed from Infrawrench Cloud, which reaches public addresses only. `crypto probe <host>` probes from this machine instead.",
      ),
    );
  }),
).pipe(
  Command.withDescription("The TLS and SSH endpoints the organization probes"),
  Command.withSubcommands([endpointsAdd, endpointsRemove]),
);

/* ------------------------------------------------------------------ *
 * Local: scan a working tree
 * ------------------------------------------------------------------ */

/** `--fail-on vulnerable,unknown`: the statuses that fail the command, or the refusal. */
const parseFailOn = (raw: string) => {
  const names = raw
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");
  const known: readonly string[] = STATUS_ORDER;
  const unknown = names.filter((name) => !known.includes(name));
  if (names.length === 0 || unknown.length > 0) {
    return Effect.fail(
      new CliUsageError({
        message: `--fail-on takes one or more of ${STATUS_ORDER.join(", ")} (comma-separated), got "${raw}"`,
      }),
    );
  }
  return Effect.succeed(names);
};

const fileAssetLocation = (asset: CryptoAsset) =>
  asset.location.kind === "file" ? `${asset.location.path}:${asset.location.line}` : "";

/** `infrawrench crypto scan [path]`: the forge's scanner, over files on this machine. */
const scan = Command.make(
  "scan",
  {
    path: Argument.String("path").pipe(
      Argument.withDescription("The directory or file to scan (default: the current directory)"),
      Argument.optional,
    ),
    cbom: Flag.String("cbom").pipe(
      Flag.withMetavar("file"),
      Flag.withDescription("Also write the findings as a CycloneDX 1.7 CBOM to this file"),
      Flag.optional,
    ),
    failOn: Flag.String("fail-on").pipe(
      Flag.withMetavar("status[,status]"),
      Flag.withDescription(
        "Exit 1 when any asset has one of these statuses (vulnerable, unknown, ...), for CI",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("crypto.scan")(function* (input) {
    const session = yield* CliSession;
    const failOn = Option.isSome(input.failOn) ? yield* parseFailOn(input.failOn.value) : [];
    const root = path.resolve(Option.getOrElse(input.path, () => "."));
    const core = yield* loadCore;

    const scanned = yield* Effect.try({
      try: () => scanCryptoTree(core, root),
      catch: (error) =>
        new CliFailure({
          message: `Cannot scan ${root}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    });
    const { result, walk } = scanned;

    const cbomPath = Option.getOrUndefined(input.cbom);
    if (cbomPath !== undefined) {
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      const document = core.serializeCryptoCbom(
        core.buildCryptoCbom(result.assets, {
          timestamp,
          subject: { name: path.basename(root) || root },
        }),
      );
      yield* Effect.try({
        try: () => writeFileSync(cbomPath, document, "utf8"),
        catch: (error) =>
          new CliFailure({
            message: `Cannot write ${cbomPath}: ${error instanceof Error ? error.message : String(error)}`,
          }),
      });
    }

    const counts = core.countCryptoAssets(result.assets);
    const failing = result.assets.filter((asset) => failOn.includes(asset.status)).length;

    if (session.output === "json") {
      yield* Print.json({
        root,
        ...result,
        counts,
        walk,
        ...(cbomPath !== undefined ? { cbom: cbomPath } : {}),
      });
    } else {
      const tally = statusTally(counts.byStatus);
      yield* Print.line(
        `${c.bold(safe(root))} ${c.dim(
          `· ${plural(result.filesScanned, "file")} scanned (${formatBytes(result.bytesScanned)}) · ${plural(result.assets.length, "asset")}`,
        )}${tally ? `  ${tally}` : ""}`,
      );

      if (result.assets.length === 0) {
        yield* Print.line();
        yield* Print.line(c.dim("No public-key cryptography found in the files read."));
      }
      // Grouped by status, worst first; within a group the scanner's order (path, line).
      for (const group of STATUS_ORDER) {
        const assets = result.assets.filter((asset) => asset.status === group);
        if (assets.length === 0) continue;
        yield* Print.line();
        yield* Print.line(`${paintStatus(group)} ${c.dim(`· ${assets.length}`)}`);
        yield* Print.table(
          assets,
          [
            { header: "", value: (a) => priorityCell(a.priority) },
            { header: "where", value: (a) => safe(fileAssetLocation(a)) },
            { header: "algorithm", value: (a) => safe(core.cryptoAlgorithmLabel(a)) },
            { header: "usage", value: (a) => c.dim(a.usage) },
            {
              header: "rule",
              value: (a) =>
                c.dim(
                  `${a.ruleId}${a.confidence === "confirmed" ? "" : ` (${a.confidence})`}${a.detail.leakedPrivateKey ? " · private key committed" : ""}`,
                ),
            },
          ],
          { indent: 2 },
        );
      }

      // What was not read, said out loud: a scan that skipped half the tree
      // and found nothing is not a clean result.
      const skipped = Object.entries(result.skippedCounts)
        .filter(([, n]) => (n ?? 0) > 0)
        .map(([why, n]) => `${n} ${why}`);
      if (walk.directoriesSkipped > 0) {
        skipped.push(
          `${plural(walk.directoriesSkipped, "dependency or build directory", "dependency or build directories")}`,
        );
      }
      if (walk.symlinksSkipped > 0) skipped.push(plural(walk.symlinksSkipped, "symbolic link"));
      if (walk.unreadable > 0) skipped.push(`${walk.unreadable} unreadable`);
      yield* Print.line();
      if (skipped.length > 0) yield* Print.line(c.dim(`Not read: ${skipped.join(", ")}.`));
      if (result.capsHit.length > 0 || walk.entryCapHit) {
        const caps = [...result.capsHit, ...(walk.entryCapHit ? ["directory-entries"] : [])];
        yield* Print.line(
          c.yellow(`Caps hit: ${caps.join(", ")}. Part of the tree was not scanned.`),
        );
      }
      if (cbomPath !== undefined) yield* Print.line(c.dim(`Wrote ${safe(cbomPath)}`));
      yield* Print.line(
        c.dim(
          `Scanner ${result.scannerVersion}, run on this machine: nothing was uploaded. Terraform attributes are read on the forge, not here.`,
        ),
      );
    }

    if (failing > 0) {
      yield* Print.errLine(
        c.red(`${plural(failing, "asset")} with status ${failOn.join(" or ")} (--fail-on).`),
      );
      return yield* new CliExit({ exitCode: 1 });
    }
  }),
).pipe(
  Command.withDescription(
    "Find RSA, Diffie-Hellman and elliptic-curve cryptography in a working tree on this machine",
  ),
);

/* ------------------------------------------------------------------ *
 * Local: probe one endpoint
 * ------------------------------------------------------------------ */

/** Why a probe did not finish. A class this build does not know reads as itself. */
const PROBE_ERRORS: Partial<Record<string, string>> = {
  dns: "the name did not resolve",
  refused: "nothing accepted the connection",
  timeout: "no answer inside the time allowed",
  "tls-alert": "the server ended the TLS handshake with an alert",
  "not-tls": "something answered, and it was not TLS",
  "not-ssh": "something answered, and it was not SSH protocol 2",
  "blocked-address": "the address is one the prober does not connect to",
  unsupported: "this runtime cannot run the probe",
  other: "the connection failed",
} satisfies Record<CryptoProbeErrorClass, string>;

const HYBRID_ANSWERS: Partial<Record<string, string>> = {
  yes: c.green("yes"),
  no: c.red("no"),
  unconfirmed: c.yellow("unconfirmed (the server took the classical share it was handed)"),
};

/** `infrawrench crypto probe <host[:port]> [--ssh]`: what an endpoint negotiates, from here. */
const probe = Command.make(
  "probe",
  {
    host: Argument.String("host[:port]").pipe(
      Argument.withDescription("A hostname or address, host:port, or an https:// or ssh:// URL"),
    ),
    ...protocolFlags,
    timeout: boundedInt("timeout", 1, 60).pipe(
      Flag.withMetavar("seconds"),
      Flag.withDescription("Give up after this long (default 8)"),
      Flag.optional,
    ),
  },
  Effect.fn("crypto.probe")(function* (input) {
    const session = yield* CliSession;
    const core = yield* loadCore;
    const target = core.parseCryptoEndpointValue(input.host, {
      protocol: input.ssh ? "ssh" : undefined,
      port: Option.getOrUndefined(input.port),
    });
    if (!target) {
      return yield* new CliUsageError({
        message:
          `"${input.host}" is not an endpoint to probe. Give a hostname or address, host:port, ` +
          "or an https:// or ssh:// URL (a wildcard or a plain http:// URL has nothing to negotiate).",
      });
    }

    // Always resolves: a failure is a result with an `errorClass`.
    const result = yield* Effect.promise(() =>
      core.runCryptoEndpointProbe(
        target,
        createLocalProbeTransport(),
        Option.isSome(input.timeout) ? { timeoutMs: input.timeout.value * 1000 } : {},
      ),
    );
    const observation = { ...result, checkedAt: result.checkedAt.toISOString() };
    const endpointStatus = core.cryptoEndpointStatus(target, observation);
    const assets = core.cryptoEndpointProbeAssets(target, observation);
    const unreachable = endpointStatus === "unreachable";

    if (session.output === "json") {
      yield* Print.json({ target, status: endpointStatus, result: observation, assets });
    } else {
      yield* Print.line(
        `${c.bold(hostPort(target))} ${c.dim(target.protocol)}  ${paintEndpoint(endpointStatus)}`,
      );
      const facts: Array<[string, string]> = [];
      if (result.tlsVersion) facts.push(["TLS version", safe(result.tlsVersion)]);
      if (result.negotiatedGroup) facts.push(["negotiated group", safe(result.negotiatedGroup)]);
      if (result.ssh) {
        facts.push(["server", safe(result.ssh.banner)]);
        facts.push(["key exchange", result.ssh.kexAlgorithms.map(safe).join(", ")]);
        facts.push(["host keys", result.ssh.hostKeyAlgorithms.map(safe).join(", ")]);
      }
      if (result.hybridSupported) {
        facts.push([
          "hybrid key exchange",
          HYBRID_ANSWERS[result.hybridSupported] ?? result.hybridSupported,
        ]);
      }
      if (result.pqOnlySupported !== null) {
        facts.push(["post-quantum only", result.pqOnlySupported ? c.green("yes") : "no"]);
      }
      if (result.certificate) {
        facts.push(["certificate key", safe(core.cryptoAlgorithmLabel(result.certificate))]);
      }
      if (result.errorClass) {
        facts.push([
          unreachable ? "not reached" : "cut short",
          c.yellow(PROBE_ERRORS[result.errorClass] ?? result.errorClass),
        ]);
      }
      if (facts.length > 0) yield* Print.keyValues(facts);

      if (assets.length > 0) {
        yield* Print.line();
        yield* Print.table(assets, [
          { header: "", value: (a) => priorityCell(a.priority) },
          { header: "status", value: (a) => paintStatus(a.status) },
          { header: "algorithm", value: (a) => safe(core.cryptoAlgorithmLabel(a)) },
          { header: "usage", value: (a) => c.dim(a.usage) },
        ]);
      }
      yield* Print.line();
      yield* Print.line(
        c.dim(
          unreachable
            ? "A probe that did not reach the endpoint says nothing about its cryptography."
            : target.protocol === "ssh"
              ? "Probed from this machine. No key exchange or authentication was started."
              : "Probed from this machine. The certificate was not verified and nothing was sent over the connection.",
        ),
      );
    }
    // The answer a script reads: no answer is a failure, whatever the answer would have been.
    if (unreachable) return yield* new CliExit({ exitCode: 1 });
  }),
).pipe(
  Command.withDescription(
    "Probe a TLS or SSH endpoint from this machine: version, key exchange, hybrid support",
  ),
);

export const crypto = Command.make("crypto", listFlags, listInventory).pipe(
  Command.withDescription(
    "Quantum readiness: where RSA and elliptic-curve cryptography is used, most urgent first",
  ),
  Command.withSubcommands([summaryCommand, scan, cbom, probe, dismiss, restore, endpointsCommand]),
);
