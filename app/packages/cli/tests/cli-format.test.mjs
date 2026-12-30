import { beforeAll, describe, expect, it } from "vitest";
import * as f from "@cli/format.ts";
import * as l from "@cli/commands/leaks.ts";
import * as tree from "@cli/commands/graph.ts";
import * as idle from "@cli/commands/idle.ts";
import { formatChangeTime } from "@cli/dates.ts";
import { reportMatches } from "@cli/reports.ts";
import { leakFlag } from "@cli/values.ts";
import { parseGroupByFlag as group } from "@cli/cost_flags.ts";
import { setColorEnabled } from "@cli/output.ts";
import { json, plain, unwrap } from "./bindings.mjs";
const asInput =
  (fn) =>
  (value, ...args) =>
    fn(json(value), ...args);
const lookup = (fn) => (rows, query) => {
  const items = fn(rows.map(json), query).map(plain);
  return items.length === 1
    ? {
        match: items[0],
      }
    : {
        match: null,
        candidates: items,
      };
};
const renderTree = async (id, children, label, { maxDepth = 12, seen } = {}) => {
  const result = plain(
    await tree.renderTree(
      id,
      (k) => children(k).map(json),
      (k) => label(k) ?? "",
      maxDepth,
    ),
  );
  result.seen.forEach((k) => seen?.add(k));
  return result.lines;
};
const { shortId, formatCheckStatus } = f;
const formatIdleValue = asInput(idle.formatIdleValue),
  describeIdleEvidence = asInput(idle.describeIdleEvidence);
const githubRepoFromRemote = (url) => f.githubRepoFromRemote(url) || null;
const parseNameStatusZ = (text) => f.parseNameStatusZ(text).map(plain);
const anomalyDeltaPercent = (a, b, kind = "") => f.anomalyDeltaPercent(a, b, kind) || null;
const shareOfTotal = (a, b) => f.shareOfTotal(a, b) || null;
const matchIdPrefix = lookup(f.idPrefixMatches),
  matchCostReport = lookup(reportMatches);
const matchService = lookup(f.matchService),
  matchVirtualTag = lookup(f.matchVirtualTag);
const precisionChart = (items, width = 20) => f.precisionChart(items.map(json), width);
const unitCostRatioLabel = (mode, currency, unit, scale = 1) =>
  f.unitCostRatioLabel(mode, currency, unit, scale);
const budgetFigures = (row) => plain(f.budgetFigures(json(row)));
const orderBudgetTree = (rows) => f.orderBudgetTree(rows.map(json)).map(plain);
const orderScoreRows = (rows) => f.orderScoreRows(rows.map(json)).map(plain);
const formatGroupBy = (name, key) => f.formatGroupBy(name ?? "", key ?? "");
const formatVirtualTagRule = (item, name = (id) => id) =>
  f.formatVirtualTagRule(
    json(item),
    (item.allocations ?? [])
      .filter((a) => a.metricId)
      .map((a) =>
        json({
          id: a.metricId,
          name: name(a.metricId),
        }),
      ),
  );
const parseGroupByFlag = (s, known) => {
  const r = group(s, known, "--group-by");
  return r.ok
    ? plain(r.value)
    : {
        error: r.error.message,
      };
};
const formatScorecardParams = (params, name = (k) => k) =>
  f.formatScorecardParams(
    json(params),
    json(Object.fromEntries(Object.keys(params).map((k) => [k, name(k)]))),
  );
const leakRotateRefusal = (value) => l.leakRotateRefusal(json(value)) || null;
const parseLeakDismissReason = (raw) => plain(unwrap(leakFlag("reason", raw ?? "")));
const parseLeakStatusFlag = (raw) => {
  const state = plain(unwrap(leakFlag("status", raw ?? "open")));
  return state === "all" ? null : state;
};
const anomalyDriverLabel = asInput(f.anomalyDriverLabel);
const anomalyFeedbackLabel = asInput(f.anomalyFeedbackLabel);
const suppressionCoverLabel = asInput(f.suppressionCoverLabel);
const formatBillingRule = asInput(f.formatBillingRule);
const formatMetricAlertCondition = asInput(f.formatMetricAlertCondition);
const formatMetricAlertSelector = asInput(f.formatMetricAlertSelector);
const formatUnitCostRatio = asInput(f.formatUnitCostRatio);
const formatInvoiceStatus = asInput(f.formatInvoiceStatus);
const formatInvoiceTotal = asInput(f.formatInvoiceTotal);
const budgetBar = asInput(f.budgetBar);
const formatBudgetPeriod = asInput(f.formatBudgetPeriod);
const formatBudgetValue = asInput(f.formatBudgetValue);
const formatScoreCell = asInput(f.formatScoreCell);
const formatServiceCostLine = asInput(f.formatServiceCostLine);
const formatServiceOwners = asInput(f.formatServiceOwners);
const formatServiceTier = asInput(f.formatServiceTier);
const formatLeakCounts = asInput(l.formatLeakCounts);
const formatLeakLocation = asInput(l.formatLeakLocation);
const formatLeakScanner = asInput(l.formatLeakScanner);
const formatLeakSeverity = asInput(l.formatLeakSeverity);
const formatLeakStatus = asInput(l.formatLeakStatus);
const formatLeakTarget = asInput(l.formatLeakTarget);
beforeAll(() => setColorEnabled(false));
function adjacency(map) {
  return (id) =>
    (map[id] ?? []).map((child) => ({
      id: child,
      caption: `via ${child}`,
    }));
}
const identity = (id) => id;
describe("renderTree", () => {
  it("renders nothing for a leaf", async () => {
    expect(await renderTree("a", adjacency({}), identity)).toEqual([]);
  });
  it("draws branch glyphs and indents children under their parent", async () => {
    const lines = await renderTree(
      "root",
      adjacency({
        root: ["a", "b"],
        a: ["a1"],
      }),
      identity,
    );
    expect(lines).toEqual(["├─ a  via a", "│  └─ a1  via a1", "└─ b  via b"]);
  });
  it("uses blank continuation under the last child", async () => {
    const lines = await renderTree(
      "root",
      adjacency({
        root: ["a"],
        a: ["a1"],
      }),
      identity,
    );
    expect(lines).toEqual(["└─ a  via a", "   └─ a1  via a1"]);
  });
  it("marks a link back to the root and does not recurse forever", async () => {
    const lines = await renderTree(
      "a",
      adjacency({
        a: ["b"],
        b: ["a"],
      }),
      identity,
    );
    expect(lines).toEqual(["└─ b  via b", "   └─ a  via a ↺"]);
  });
  it("breaks a longer cycle rather than hanging", async () => {
    const lines = await renderTree(
      "a",
      adjacency({
        a: ["b"],
        b: ["c"],
        c: ["b"],
      }),
      identity,
    );
    expect(lines.at(-1)).toContain("↺");
    expect(lines).toHaveLength(3);
  });
  it("stops at the depth cap and marks the branch", async () => {
    const chain = adjacency({
      a: ["b"],
      b: ["c"],
      c: ["d"],
      d: ["e"],
    });
    const lines = await renderTree("a", chain, identity, {
      maxDepth: 2,
    });
    expect(lines).toEqual(["└─ b  via b", "   └─ c  via c …"]);
  });
  it("drops children whose node is unknown", async () => {
    const lines = await renderTree(
      "root",
      adjacency({
        root: ["known", "missing"],
      }),
      (id) => (id === "missing" ? null : id),
    );
    expect(lines).toEqual(["├─ known  via known"]);
  });
  it("records visited ids in a caller-supplied set", async () => {
    const seen = new Set(["root"]);
    await renderTree(
      "root",
      adjacency({
        root: ["a"],
        a: ["b"],
      }),
      identity,
      {
        seen,
      },
    );
    expect([...seen].sort()).toEqual(["a", "b", "root"]);
  });
});
describe("anomalyDeltaPercent", () => {
  it("reports the rise over baseline, rounded", () => {
    expect(anomalyDeltaPercent(2730, 1000)).toBe("+173%");
  });
  it("is null when the baseline is zero — a new key has nothing to be up from", () => {
    expect(anomalyDeltaPercent(5000, 0)).toBeNull();
    expect(anomalyDeltaPercent(5000, -1)).toBeNull();
  });
  it("keeps the sign explicit for a small rise", () => {
    expect(anomalyDeltaPercent(1050, 1000)).toBe("+5%");
  });
  it("is null for a new spend source however its baseline rounded", () => {
    expect(anomalyDeltaPercent(500_000, 1, "new_source")).toBeNull();
    expect(anomalyDeltaPercent(500_000, 0, "new_source")).toBeNull();
  });
  it("still reports a percentage for a spike with the same numbers", () => {
    expect(anomalyDeltaPercent(500_000, 1, "spike")).not.toBeNull();
  });
});
describe("formatChangeTime", () => {
  it("renders a UTC minute-precision stamp", () => {
    expect(formatChangeTime("2026-07-30T14:05:09.123Z")).toBe("2026-07-30 14:05");
  });
  it("passes an unparseable value through rather than printing Invalid Date", () => {
    expect(formatChangeTime("not a date")).toBe("not a date");
  });
});
describe("formatMetricAlertCondition", () => {
  it("renders the one-line condition", () => {
    expect(
      formatMetricAlertCondition({
        metricKey: "CPU %",
        comparator: ">",
        threshold: 90,
        forMinutes: 15,
      }),
    ).toBe("CPU % > 90 for 15m");
  });
});
describe("formatMetricAlertSelector", () => {
  it("joins the set parts with a middle dot", () => {
    expect(
      formatMetricAlertSelector({
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
        tagKey: "env",
        tagValue: "prod",
      }),
    ).toBe("aws · ec2-instance · env=prod");
  });
  it("renders a value-less tag as just the key", () => {
    expect(
      formatMetricAlertSelector({
        pluginId: null,
        resourceTypeId: null,
        tagKey: "env",
        tagValue: null,
      }),
    ).toBe("env");
  });
  it("says all resources for an empty selector", () => {
    expect(
      formatMetricAlertSelector({
        pluginId: null,
        resourceTypeId: null,
        tagKey: null,
        tagValue: null,
      }),
    ).toBe("all resources");
  });
});
describe("matchCostReport", () => {
  const reports = [
    {
      id: "id-1",
      name: "Monthly spend",
    },
    {
      id: "id-2",
      name: "Monthly spend by team",
    },
    {
      id: "id-3",
      name: "EC2 only",
    },
  ];
  it("matches an exact id", () => {
    expect(matchCostReport(reports, "id-2")).toEqual({
      match: reports[1],
    });
  });
  it("prefers an exact name over a substring of a longer one", () => {
    expect(matchCostReport(reports, "Monthly spend")).toEqual({
      match: reports[0],
    });
  });
  it("is case- and whitespace-insensitive on names", () => {
    expect(matchCostReport(reports, "  ec2 ONLY ")).toEqual({
      match: reports[2],
    });
  });
  it("matches a unique substring", () => {
    expect(matchCostReport(reports, "by team")).toEqual({
      match: reports[1],
    });
  });
  it("refuses an ambiguous substring and names the candidates", () => {
    const result = matchCostReport(reports, "Monthly");
    expect(result.match).toBeNull();
    expect(result.match === null && result.candidates).toHaveLength(2);
  });
  it("reports no candidates for a miss", () => {
    const result = matchCostReport(reports, "nothing like this");
    expect(result.match).toBeNull();
    expect(result.match === null && result.candidates).toHaveLength(0);
  });
});
describe("formatUnitCostRatio", () => {
  it("prints a gap as an em dash, never as zero", () => {
    expect(formatUnitCostRatio(null, "unit_cost")).toBe("—");
    expect(formatUnitCostRatio(null, "margin")).toBe("—");
  });
  it("prints a genuine zero as zero", () => {
    expect(formatUnitCostRatio(0, "unit_cost")).toBe("0");
  });
  it("never prints a non-finite value", () => {
    expect(formatUnitCostRatio(Number.POSITIVE_INFINITY, "unit_cost")).toBe("—");
    expect(formatUnitCostRatio(Number.NaN, "unit_cost")).toBe("—");
  });
  it("keeps significant digits on a sub-cent unit cost", () => {
    expect(formatUnitCostRatio(0.0000123, "unit_cost")).toBe("0.0000123");
    expect(formatUnitCostRatio(0.0125, "unit_cost")).toBe("0.0125");
  });
  it("renders margin as a percentage, including a negative one", () => {
    expect(formatUnitCostRatio(0.6, "margin")).toBe("60.0%");
    expect(formatUnitCostRatio(-0.5, "margin")).toBe("-50.0%");
  });
});
describe("unitCostRatioLabel", () => {
  it("names the currency and the unit", () => {
    expect(unitCostRatioLabel("unit_cost", "USD", "customer")).toBe("USD/customer");
  });
  it("says margin rather than a currency for the margin mode", () => {
    expect(unitCostRatioLabel("margin", "USD", "customer")).toBe("margin");
  });
  it("falls back to a generic unit rather than printing a bare slash", () => {
    expect(unitCostRatioLabel("unit_cost", "EUR", "")).toBe("EUR/unit");
  });
});
describe("formatBillingRule", () => {
  it("renders a markup with a sign and its scope", () => {
    expect(
      formatBillingRule({
        match: {
          tagKey: "team",
          tagValue: "platform",
        },
        adjustment: {
          kind: "percentage",
          percent: 15,
        },
      }),
    ).toBe("+15% on tag team=platform");
  });
  it("renders a discount without inventing a plus sign", () => {
    expect(
      formatBillingRule({
        match: {},
        adjustment: {
          kind: "percentage",
          percent: -8,
        },
      }),
    ).toBe("-8% on all spend");
  });
  it("says 'all spend' for a catch-all rather than leaving the scope blank", () => {
    expect(
      formatBillingRule({
        match: {},
        adjustment: {
          kind: "percentage",
          percent: 3,
        },
      }),
    ).toBe("+3% on all spend");
  });
  it("renders a fixed charge with its period and where it is booked", () => {
    expect(
      formatBillingRule({
        match: {
          pluginId: "aws",
        },
        adjustment: {
          kind: "fixed",
          amount: 3000,
          currency: "USD",
          period: "monthly",
          targetKind: "cost_centre",
          targetId: "cc-eng",
        },
      }),
    ).toBe("3000 USD/month → cost centre cc-eng on provider aws");
  });
  it("renders a reallocation as a move", () => {
    expect(
      formatBillingRule({
        match: {
          service: "AmazonEKS",
        },
        adjustment: {
          kind: "reallocation",
          targetKind: "account",
          targetId: "acct-shared",
        },
      }),
    ).toBe("move to account acct-shared on service AmazonEKS");
  });
  it("ANDs every set match field, charge type included", () => {
    expect(
      formatBillingRule({
        match: {
          tagKey: "env",
          accountId: "acct-a",
          service: "AmazonS3",
          chargeType: "usage",
        },
        adjustment: {
          kind: "percentage",
          percent: 5,
        },
      }),
    ).toBe("+5% on has tag env and account acct-a and service AmazonS3 and charge type usage");
  });
});
describe("formatInvoiceStatus", () => {
  it("says a draft recomputes, because that is the whole difference", () => {
    expect(
      formatInvoiceStatus({
        status: "draft",
      }),
    ).toBe("draft (recomputes)");
  });
  it("dates an issued invoice from the transition that produced it", () => {
    expect(
      formatInvoiceStatus({
        status: "approved",
        issuedAt: "2026-02-03T09:14:00.000Z",
      }),
    ).toBe("approved 2026-02-03");
    expect(
      formatInvoiceStatus({
        status: "sent",
        sentAt: "2026-02-04T11:00:00.000Z",
      }),
    ).toBe("sent 2026-02-04");
    expect(
      formatInvoiceStatus({
        status: "void",
        voidedAt: "2026-02-09T08:00:00.000Z",
      }),
    ).toBe("void 2026-02-09");
  });
  it("degrades to the bare status when the timestamp is missing", () => {
    expect(
      formatInvoiceStatus({
        status: "approved",
      }),
    ).toBe("approved");
  });
});
describe("formatInvoiceTotal", () => {
  it("never prints 0.00 for an uncomputed draft", () => {
    expect(formatInvoiceTotal(null, "GBP")).toBe("not computed");
    expect(formatInvoiceTotal(undefined, "GBP")).toBe("not computed");
  });
  it("prints the invoice currency first when an amount could not be converted", () => {
    expect(
      formatInvoiceTotal(
        {
          billed: {
            SEK: 4000,
            GBP: 1200.5,
          },
        },
        "GBP",
      ),
    ).toBe("1200.50 GBP + 4000.00 SEK");
  });
  it("prints a zero total in the invoice currency rather than nothing", () => {
    expect(
      formatInvoiceTotal(
        {
          billed: {},
        },
        "USD",
      ),
    ).toBe("0.00 USD");
  });
});
describe("budget tree", () => {
  const row = (over = {}) => ({
    id: "b",
    name: "B",
    amountCents: 100_00,
    currency: "USD",
    month: "2026-10",
    actualCents: 50_00,
    forecastCents: 90_00,
    currentMonthEvents: [],
    ...over,
  });
  it("reads an older server's row as a monthly spend budget", () => {
    expect(budgetFigures(row())).toEqual({
      limit: 100_00,
      actual: 50_00,
      forecast: 90_00,
      percent: 50,
    });
    expect(formatBudgetPeriod(row())).toBe("2026-10");
  });
  it("prints a usage budget in its unit", () => {
    const usage = row({
      measure: "usage",
      usageUnit: "tokens",
      periodLimit: 2_000_000,
      actualUsage: 1_500_000,
      forecastUsage: null,
    });
    expect(budgetFigures(usage).percent).toBe(75);
    expect(formatBudgetValue(usage, 1_500_000)).toBe("1.5M tokens");
    expect(formatBudgetValue(row(), 123_456)).toBe("$1,235");
  });
  it("names a custom period and an inactive one", () => {
    expect(
      formatBudgetPeriod(
        row({
          periodStart: "2026-10-05",
          periodEnd: "2026-10-18",
        }),
      ),
    ).toBe("2026-10-05 → 2026-10-18");
    expect(
      formatBudgetPeriod(
        row({
          periodStart: "2026-10-01",
          periodEnd: "2026-10-31",
        }),
      ),
    ).toBe("2026-10");
    expect(
      formatBudgetPeriod(
        row({
          periodStart: null,
          periodEnd: null,
        }),
      ),
    ).toBe("no active period");
  });
  it("orders parents before children and keeps orphans", () => {
    const order = orderBudgetTree([
      row({
        id: "child",
        parentBudgetId: "root",
      }),
      row({
        id: "root",
      }),
      row({
        id: "orphan",
        parentBudgetId: "gone",
      }),
    ]).map(({ row: r, depth }) => `${r.id}:${depth}`);
    expect(order).toEqual(["root:0", "child:1", "orphan:0"]);
  });
  it("draws a capped bar", () => {
    expect(budgetBar(50, 4)).toBe("██░░");
    expect(budgetBar(250, 4)).toBe("████");
    expect(budgetBar(null, 3)).toBe("···");
  });
});
describe("parseGroupByFlag", () => {
  const plain = ["provider", "service"];
  it("passes plain dimensions and none through without a key", () => {
    expect(parseGroupByFlag("service", plain)).toEqual({
      groupBy: "service",
    });
    expect(parseGroupByFlag("none", plain)).toEqual({
      groupBy: "none",
    });
  });
  it("reads a key from colon, equals and the query language's bracket form", () => {
    expect(parseGroupByFlag("virtual_tag:team", plain)).toEqual({
      groupBy: "virtual_tag",
      tagKey: "team",
    });
    expect(parseGroupByFlag("tag=env", plain)).toEqual({
      groupBy: "tag",
      tagKey: "env",
    });
    expect(parseGroupByFlag("virtual_tag['cost:centre']", plain)).toEqual({
      groupBy: "virtual_tag",
      tagKey: "cost:centre",
    });
    expect(parseGroupByFlag('tag["env"]', plain)).toEqual({
      groupBy: "tag",
      tagKey: "env",
    });
  });
  it("reads a Kubernetes label prefix as a grouping on that tag", () => {
    expect(parseGroupByFlag("k8s_node_label:team", plain)).toEqual({
      groupBy: "tag",
      tagKey: "k8s_node_label:team",
    });
    expect(parseGroupByFlag("k8s_pvc_label['app.kubernetes.io/name']", plain)).toEqual({
      groupBy: "tag",
      tagKey: "k8s_pvc_label:app.kubernetes.io/name",
    });
    const bare = parseGroupByFlag("k8s_node_label", plain);
    expect("error" in bare && bare.error).toContain("infrawrench costs tag-keys");
  });
  it("refuses a keyed dimension without a key, pointing at where keys are listed", () => {
    const result = parseGroupByFlag("virtual_tag", plain);
    expect("error" in result && result.error).toContain("infrawrench virtual-tags");
    expect("error" in parseGroupByFlag("tag:", plain)).toBe(true);
  });
  it("refuses a key on a plain dimension and an unknown dimension", () => {
    expect("error" in parseGroupByFlag("service:ec2", plain)).toBe(true);
    const unknown = parseGroupByFlag("colour", plain);
    expect("error" in unknown && unknown.error).toContain("virtual_tag:<key>");
  });
});
describe("formatGroupBy", () => {
  it("brackets the key for keyed dimensions only", () => {
    expect(formatGroupBy(null)).toBe("one total");
    expect(formatGroupBy("service", "ignored")).toBe("each service");
    expect(formatGroupBy("tag", "env")).toBe("each tag[env]");
    expect(formatGroupBy("virtual_tag", "team")).toBe("each virtual_tag[team]");
  });
});
describe("formatVirtualTagRule", () => {
  const base = {
    query: "",
    startsOn: null,
    endsOn: null,
    kind: "value",
    value: "platform",
    sources: [],
    valueTransform: "none",
    allocations: [],
  };
  it("describes a fixed value over everything", () => {
    expect(formatVirtualTagRule(base)).toBe("everything → 'platform'");
  });
  it("describes copied keys with prefixes, case fold and time bounds", () => {
    expect(
      formatVirtualTagRule({
        ...base,
        query: "provider = 'aws'",
        kind: "tag",
        value: null,
        sources: [
          {
            tagKey: "env",
            valuePrefix: null,
          },
          {
            tagKey: "Environment",
            valuePrefix: "aws-",
          },
        ],
        valueTransform: "lower",
        startsOn: "2026-04-01",
      }),
    ).toBe(
      "provider = 'aws' → copy of env, Environment (prefix 'aws-'), lowercase from 2026-04-01",
    );
  });
  it("describes splits, resolving metric names", () => {
    expect(
      formatVirtualTagRule({
        ...base,
        kind: "split",
        allocations: [
          {
            value: "a",
            percent: 60,
            metricId: null,
          },
          {
            value: "b",
            percent: 40,
            metricId: null,
          },
        ],
        endsOn: "2026-03-31",
      }),
    ).toBe("everything → 'a' 60% / 'b' 40% until 2026-03-31");
    expect(
      formatVirtualTagRule(
        {
          ...base,
          kind: "metric_split",
          allocations: [
            {
              value: "a",
              percent: null,
              metricId: "m1",
            },
            {
              value: "b",
              percent: null,
              metricId: null,
            },
          ],
        },
        (id) => (id === "m1" ? "Requests" : id),
      ),
    ).toBe("everything → 'a' by Requests / 'b' by ?");
  });
});
describe("shareOfTotal", () => {
  it("is a one-decimal percentage, and null with nothing to divide", () => {
    expect(shareOfTotal(25, 200)).toBe("12.5%");
    expect(shareOfTotal(0, 200)).toBe("0.0%");
    expect(shareOfTotal(0, 0)).toBeNull();
  });
});
describe("matchVirtualTag", () => {
  const tags = [
    {
      id: "t1",
      key: "team",
      name: "Team",
    },
    {
      id: "t2",
      key: "env",
      name: "Environment",
    },
    {
      id: "t3",
      key: "team-legacy",
      name: "Team (legacy)",
    },
  ];
  it("prefers id, then key, then name", () => {
    expect(matchVirtualTag(tags, "t2").match?.key).toBe("env");
    expect(matchVirtualTag(tags, "team").match?.id).toBe("t1");
    expect(matchVirtualTag(tags, "TEAM").match?.id).toBe("t1");
    expect(matchVirtualTag(tags, "environment").match?.id).toBe("t2");
  });
  it("returns candidates for an ambiguous name substring", () => {
    const found = matchVirtualTag(tags, "tea");
    expect(found.match).toBeNull();
    expect(!found.match && found.candidates.map((t) => t.id)).toEqual(["t1", "t3"]);
  });
});
describe("anomalyDriverLabel", () => {
  const resource = (key, label, deltaCents, share) => ({
    facet: "resource",
    key,
    label,
    deltaCents,
    share,
  });
  it("names the resource that carried most of the rise, with its share", () => {
    expect(
      anomalyDriverLabel({
        contributors: [
          resource("i-small", "i-small", 1_000, 0.25),
          resource("i-0abc", "web-1", 9_000, 0.64),
          {
            ...resource("acc", "Production", 20_000, 1),
            facet: "account",
          },
        ],
      }),
    ).toBe("web-1 64%");
  });
  it("is a dash when nothing qualifies", () => {
    expect(anomalyDriverLabel({})).toBe("-");
    expect(
      anomalyDriverLabel({
        contributors: [resource("i-1", "i-1", 500, 0.1)],
      }),
    ).toBe("-");
    expect(
      anomalyDriverLabel({
        contributors: [
          {
            ...resource("", "Other", 9_000, 0.9),
            other: true,
          },
        ],
      }),
    ).toBe("-");
  });
});
describe("anomalyFeedbackLabel", () => {
  it("names the verdict and who gave it", () => {
    expect(
      anomalyFeedbackLabel({
        feedback: {
          verdict: "expected",
          byName: "Astrid",
        },
      }),
    ).toBe("expected by Astrid");
    expect(
      anomalyFeedbackLabel({
        feedback: {
          verdict: "unexpected",
          byName: null,
        },
      }),
    ).toBe("unexpected");
  });
  it("prefers a verdict over a suppression, and falls back to a dash", () => {
    expect(
      anomalyFeedbackLabel({
        feedback: {
          verdict: "expected",
          byName: null,
        },
        suppressionId: "s1",
      }),
    ).toBe("expected");
    expect(
      anomalyFeedbackLabel({
        feedback: null,
        suppressionId: "s1",
      }),
    ).toBe("suppressed");
    expect(anomalyFeedbackLabel({})).toBe("-");
  });
  it("strips control characters from the name and clips long ones", () => {
    const label = anomalyFeedbackLabel({
      feedback: {
        verdict: "expected",
        byName: "A\u001b[2Jvery long display name indeed",
      },
    });
    expect(label).not.toContain("\u001b");
    expect(label.length).toBeLessThanOrEqual(32);
    expect(label.endsWith("…")).toBe(true);
  });
});
describe("matchIdPrefix", () => {
  const rows = [
    {
      id: "abcd1234-0000",
    },
    {
      id: "abcd9999-0000",
    },
    {
      id: "ffff0000-0000",
    },
  ];
  it("matches an exact id, then a unique prefix", () => {
    expect(matchIdPrefix(rows, "ffff0000-0000")).toEqual({
      match: rows[2],
    });
    expect(matchIdPrefix(rows, "abcd1")).toEqual({
      match: rows[0],
    });
  });
  it("returns the candidates for an ambiguous prefix and none for no match", () => {
    expect(matchIdPrefix(rows, "abcd")).toEqual({
      match: null,
      candidates: [rows[0], rows[1]],
    });
    expect(matchIdPrefix(rows, "zzz")).toEqual({
      match: null,
      candidates: [],
    });
    expect(matchIdPrefix(rows, "  ")).toEqual({
      match: null,
      candidates: [],
    });
  });
  it("shortId is the first eight characters", () => {
    expect(shortId("abcd1234-0000")).toBe("abcd1234");
  });
});
describe("suppressionCoverLabel", () => {
  it("prints tag scopes as key=value and prefers a resolved label", () => {
    expect(
      suppressionCoverLabel({
        scope: "tag",
        scopeKey: "prod",
        tagKey: "env",
        scopeLabel: null,
      }),
    ).toBe("env=prod");
    expect(
      suppressionCoverLabel({
        scope: "cost_centre",
        scopeKey: "cc_1",
        tagKey: null,
        scopeLabel: "Platform",
      }),
    ).toBe("Platform");
    expect(
      suppressionCoverLabel({
        scope: "provider",
        scopeKey: "aws",
        tagKey: null,
        scopeLabel: null,
      }),
    ).toBe("aws");
  });
});
describe("precisionChart", () => {
  const period = (month, precision, expected = 1, unexpected = 1) => ({
    month,
    detected: 5,
    suppressed: 1,
    expected,
    unexpected,
    precision,
  });
  it("draws a bar against 100% with the counts beside it", () => {
    const [line] = precisionChart([period("2026-09", 0.5)], 10);
    expect(line).toBe("2026-09 █████░░░░░  50%  2 of 5 reviewed · 1 unexpected · 1 suppressed");
  });
  it("says 'no verdicts' rather than drawing an empty (0%) bar", () => {
    const [line] = precisionChart([period("2026-08", null, 0, 0)], 4);
    expect(line).toBe("2026-08 ···· no verdicts  0 of 5 reviewed · 0 unexpected · 1 suppressed");
  });
  it("handles an empty report", () => {
    expect(precisionChart([])).toEqual(["(no months)"]);
  });
});
describe("pr-check helpers", () => {
  it("reads owner/name from the GitHub remote forms git writes", () => {
    expect(githubRepoFromRemote("git@github.com:acme/infra.git")).toBe("acme/infra");
    expect(githubRepoFromRemote("https://github.com/acme/infra")).toBe("acme/infra");
    expect(githubRepoFromRemote("ssh://git@github.com/acme/my.repo.git\n")).toBe("acme/my.repo");
    expect(githubRepoFromRemote("https://gitlab.com/acme/infra.git")).toBeNull();
  });
  it("parses NUL-separated name-status output, renames included", () => {
    const out = [
      "M",
      "main.tf",
      "R087",
      "old.tf",
      "new dir/new.tf",
      "D",
      "gone.tf",
      "A",
      "k8s/app.yaml",
      "",
    ].join("\0");
    expect(parseNameStatusZ(out)).toEqual([
      {
        status: "M",
        path: "main.tf",
        previousPath: null,
      },
      {
        status: "R",
        path: "new dir/new.tf",
        previousPath: "old.tf",
      },
      {
        status: "D",
        path: "gone.tf",
        previousPath: null,
      },
      {
        status: "A",
        path: "k8s/app.yaml",
        previousPath: null,
      },
    ]);
  });
});
describe("services and scorecards helpers", () => {
  const services = [
    {
      id: "svc-1",
      slug: "checkout-api",
      name: "Checkout API",
    },
    {
      id: "svc-2",
      slug: "checkout-web",
      name: "Checkout Web",
    },
    {
      id: "svc-3",
      slug: "search",
      name: "Search",
    },
  ];
  it("matchService resolves id, slug, then case-insensitive name", () => {
    expect(matchService(services, "svc-3").match?.slug).toBe("search");
    expect(matchService(services, "checkout-web").match?.id).toBe("svc-2");
    expect(matchService(services, "checkout api").match?.id).toBe("svc-1");
    expect(matchService(services, "SEARCH").match?.id).toBe("svc-3");
  });
  it("matchService takes a unique fragment and reports an ambiguous one", () => {
    expect(matchService(services, "web").match?.id).toBe("svc-2");
    const ambiguous = matchService(services, "checkout");
    expect(ambiguous.match).toBeNull();
    expect(ambiguous.match === null && ambiguous.candidates.map((s) => s.id)).toEqual([
      "svc-1",
      "svc-2",
    ]);
    const none = matchService(services, "billing");
    expect(none.match === null && none.candidates).toEqual([]);
  });
  it("formatServiceCostLine never renders an unreadable warehouse as zero", async () => {
    const money = (amount, currency) => `${currency} ${amount}`;
    expect(
      await formatServiceCostLine(
        {
          available: false,
          totals: [],
        },
        money,
      ),
    ).toBe("unavailable");
    expect(
      await formatServiceCostLine(
        {
          available: false,
          totals: [
            {
              currency: "USD",
              amount: 0,
            },
          ],
        },
        money,
      ),
    ).toBe("unavailable");
    expect(
      await formatServiceCostLine(
        {
          available: true,
          totals: [],
        },
        money,
      ),
    ).toBe("no per-resource cost recorded");
    expect(
      await formatServiceCostLine(
        {
          available: true,
          totals: [
            {
              currency: "USD",
              amount: 120,
            },
            {
              currency: "EUR",
              amount: 30,
            },
          ],
        },
        money,
      ),
    ).toBe("USD 120 + EUR 30");
  });
  it("formatServiceOwners joins the team and the members", () => {
    expect(
      formatServiceOwners({
        ownerTeam: "payments",
        owners: [
          {
            userId: "u1",
            name: "Ana",
            email: null,
          },
          {
            userId: "u2",
            name: null,
            email: "bo@example.com",
          },
        ],
      }),
    ).toBe("payments · Ana, bo@example.com");
    expect(
      formatServiceOwners({
        ownerTeam: null,
        owners: [],
      }),
    ).toBe("no owner");
    expect(formatServiceTier(1)).toBe("T1");
    expect(formatServiceTier(null)).toBe("-");
  });
  it("formatScoreCell prints not scored rather than 0%", () => {
    expect(formatScoreCell(null, -1, 0)).toBe("n/a");
    expect(
      formatScoreCell(
        {
          score: null,
          levelName: null,
        },
        -1,
        3,
      ),
    ).toBe("not scored");
    expect(
      formatScoreCell(
        {
          score: 82.4,
          levelName: "Silver",
        },
        1,
        3,
      ),
    ).toBe("82% Silver");
    expect(
      formatScoreCell(
        {
          score: 12,
          levelName: null,
        },
        -1,
        3,
      ),
    ).toBe("12%");
  });
  it("formatCheckStatus and formatScorecardParams", () => {
    expect(formatCheckStatus("fail")).toBe("✗ fail");
    expect(formatCheckStatus("not_applicable")).toBe("- n/a");
    expect(formatScorecardParams({})).toBe("");
    expect(
      formatScorecardParams(
        {
          severities: ["critical", "high"],
          drillWithinDays: 90,
          tags: [],
        },
        (k) => (k === "drillWithinDays" ? "drill days" : k),
      ),
    ).toBe("severities=critical,high · drill days=90 · tags=(org policy)");
  });
  it("orderScoreRows sorts best first with unscored last", () => {
    const rows = orderScoreRows([
      {
        name: "b",
        score: null,
      },
      {
        name: "c",
        score: 40,
      },
      {
        name: "a",
        score: 90,
      },
      {
        name: "d",
        score: 40,
      },
    ]);
    expect(rows.map((r) => r.name)).toEqual(["a", "c", "d", "b"]);
  });
});
describe("leaked credentials helpers", () => {
  const target = {
    matchKind: "none",
    matchConfidence: "none",
    matchedAccountId: null,
    matchedAccountName: null,
    matchedResourceId: null,
    matchedResourceName: null,
    candidateAccountIds: [],
    ownerPluginName: null,
  };
  it("rates a leak critical unless it is dead and matched nothing", () => {
    expect(
      formatLeakSeverity({
        validity: "active",
        matchKind: "none",
      }),
    ).toBe("critical");
    expect(
      formatLeakSeverity({
        validity: "inactive",
        matchKind: "account",
      }),
    ).toBe("critical");
    expect(
      formatLeakSeverity({
        validity: "inactive",
        matchKind: "none",
      }),
    ).toBe("high");
    expect(
      formatLeakSeverity({
        validity: null,
        matchKind: "none",
      }),
    ).toBe("critical");
  });
  it("prints as much of the location as is known", () => {
    expect(
      formatLeakLocation({
        repository: "acme/api",
        path: "src/a.ts",
        line: 12,
      }),
    ).toBe("acme/api: src/a.ts:12");
    expect(
      formatLeakLocation({
        repository: "acme/api",
        path: null,
        line: null,
      }),
    ).toBe("acme/api");
    expect(
      formatLeakLocation({
        repository: null,
        path: ".env",
        line: null,
      }),
    ).toBe(".env");
    expect(
      formatLeakLocation({
        repository: null,
        path: null,
        line: 3,
      }),
    ).toBe("");
  });
  it("names what the leak matched", () => {
    expect(
      formatLeakTarget({
        ...target,
        matchKind: "account",
        matchConfidence: "fingerprint",
        matchedAccountName: "Prod AWS",
      }),
    ).toBe("account Prod AWS");
    expect(
      formatLeakTarget({
        ...target,
        matchKind: "account",
        matchConfidence: "token-type",
        matchedAccountName: "Prod AWS",
      }),
    ).toBe("probably account Prod AWS (by token type)");
    expect(
      formatLeakTarget({
        ...target,
        matchKind: "secret-field",
        matchedResourceName: "api-env",
      }),
    ).toBe("stored on api-env");
    expect(
      formatLeakTarget({
        ...target,
        candidateAccountIds: ["a", "b"],
        ownerPluginName: "Stripe",
      }),
    ).toBe("one of 2 Stripe accounts (by token type)");
    expect(formatLeakTarget(target)).toBe("nothing Infrawrench holds");
  });
  it("explains how a leak reached its status", () => {
    const base = {
      rotationMethod: null,
      dismissedReason: null,
      upstreamResolution: null,
      rotatedBy: null,
    };
    expect(
      formatLeakStatus({
        ...base,
        status: "open",
      }),
    ).toBe("Open");
    expect(
      formatLeakStatus({
        ...base,
        status: "rotated",
        rotationMethod: "reissued",
        rotatedBy: "ana@example.com",
      }),
    ).toBe("Rotated: Reissued in Infrawrench by ana@example.com");
    expect(
      formatLeakStatus({
        ...base,
        status: "dismissed",
        dismissedReason: "used-in-tests",
      }),
    ).toBe("Dismissed: Used in tests");
    expect(
      formatLeakStatus({
        ...base,
        status: "resolved",
        upstreamResolution: "revoked",
      }),
    ).toBe("Resolved upstream (revoked)");
  });
  it("summarizes scanners and counts", () => {
    const scanner = {
      accountName: "acme",
      label: "Secret scanning",
      lastScannedAt: "2026-10-01T09:30:00Z",
      lastError: null,
      lastCount: 3,
      returnsSecretValue: true,
    };
    expect(formatLeakScanner(scanner)).toBe(
      "acme (Secret scanning): scanned 2026-10-01 09:30, 3 findings",
    );
    expect(
      formatLeakScanner({
        ...scanner,
        returnsSecretValue: false,
        lastCount: 1,
      }),
    ).toBe(
      "acme (Secret scanning): scanned 2026-10-01 09:30, 1 finding; matches by token type only",
    );
    expect(
      formatLeakScanner({
        ...scanner,
        lastCount: 1000,
        lastPartial: true,
      }),
    ).toBe(
      "acme (Secret scanning): scanned 2026-10-01 09:30, 1000 findings; partial read, some findings may be missing",
    );
    expect(
      formatLeakScanner({
        ...scanner,
        lastScannedAt: null,
      }),
    ).toBe("acme (Secret scanning): first scan pending");
    expect(
      formatLeakScanner({
        ...scanner,
        lastError: "403 Forbidden",
      }),
    ).toBe("acme (Secret scanning): last scan failed: 403 Forbidden");
    expect(
      formatLeakCounts({
        open: 2,
        rotated: 5,
        dismissed: 0,
        resolved: 1,
      }),
    ).toBe("2 open · 5 rotated · 1 resolved upstream");
    expect(
      formatLeakCounts({
        open: 0,
        rotated: 0,
        dismissed: 0,
        resolved: 0,
      }),
    ).toBe("none");
  });
  it("parses --status and --reason", () => {
    expect(parseLeakStatusFlag(undefined)).toBe("open");
    expect(parseLeakStatusFlag("all")).toBeNull();
    expect(parseLeakStatusFlag("Dismissed")).toBe("dismissed");
    expect(() => parseLeakStatusFlag("closed")).toThrow(/--status must be one of/);
    expect(parseLeakDismissReason("wont-fix")).toBe("wont-fix");
    expect(() => parseLeakDismissReason(null)).toThrow(/needs --reason/);
    expect(() => parseLeakDismissReason("meh")).toThrow(/--reason must be one of/);
  });
  it("refuses to rotate what only the provider can rotate", () => {
    const leak = {
      id: "0123456789abcdef",
      status: "open",
      ownerPluginName: "GitHub",
      rotation: {
        mode: "reissue",
        manageUrl: null,
      },
    };
    expect(leakRotateRefusal(leak)).toBeNull();
    expect(
      leakRotateRefusal({
        ...leak,
        rotation: {
          mode: "replace",
          manageUrl: null,
        },
      }),
    ).toBeNull();
    const account = leakRotateRefusal({
      ...leak,
      rotation: {
        mode: "account",
        manageUrl: "https://github.com/settings/tokens",
      },
    });
    expect(account).toContain("Rotate it at GitHub: https://github.com/settings/tokens");
    expect(account).toContain("leaks mark-rotated 01234567");
    expect(
      leakRotateRefusal({
        ...leak,
        rotation: {
          mode: "manual",
          manageUrl: null,
        },
      }),
    ).toContain("not one Infrawrench holds");
    expect(
      leakRotateRefusal({
        ...leak,
        status: "dismissed",
      }),
    ).toContain("leaks reopen 01234567");
  });
});
describe("idle evidence formatting (mirrors client-core)", () => {
  it("formats values by unit and says no data for a missing reading", () => {
    expect(formatIdleValue(1_500_000, "bytes")).toBe("1.5 MB");
    expect(formatIdleValue(0.4, "percent")).toBe("0.4%");
    expect(formatIdleValue(12_345, "count")).toBe("12,345");
    expect(formatIdleValue(null, "bytes")).toBe("no data");
  });
  it("describes a reading with its threshold", () => {
    expect(
      describeIdleEvidence({
        metric: "RequestCount",
        label: "Requests",
        statistic: "sum",
        value: 3,
        unit: "count",
        threshold: 100,
        comparison: "atMost",
      }),
    ).toBe("Requests (RequestCount, sum): 3, flags at ≤ 100");
  });
});
