import { f, o, rt } from "@infrawrench/plugin-base";

export const ZoneResourceType = rt({
  name: "Zone",
  id: "zone",
  description: "A Cloudflare DNS zone (domain)",
  fields: [
    f("name", "Domain", { crypto: { role: "endpoint" } }),
    f("status", "Status", { showcase: true }),
    f("plan", "Plan", { showcase: true, required: false }),
    f("nameservers", "Nameservers", { required: false }),
    f("type", "Zone Type", { showcase: true, required: false }),
    f("paused", "Paused", { kind: "boolean", required: false }),
    f("originTlsCompliance", "Origin Compliance Requirements", {
      required: false,
      editable: false,
      description:
        "Key agreement requirements for connections to the origin: pqh allows only hybrid post-quantum key agreement, fips only FIPS ones, none allows hybrid and classical",
      // With no requirement Cloudflare offers the hybrid group next to
      // classical ECDH and uses what the origin supports; `pqh` leaves only
      // the hybrid. `fips` and the two together are not mapped: Cloudflare
      // does not publish which groups they leave.
      crypto: {
        role: "kex-setting",
        values: { none: ["X25519MLKEM768", "ECDH"], pqh: "X25519MLKEM768" },
      },
    }),
  ],
  outputs: [
    o("zoneId", "Zone ID"),
    o("nameservers", "Nameservers", {
      description: "Cloudflare nameservers assigned to this zone",
    }),
  ],
  supportsCreate: true,
  supportsMetrics: true,
  iconKey: "dns",
  dnsRole: { role: "zone", domainKey: "name", statusKey: "status" },
  secretExportTemplates: [
    {
      id: "zone-id",
      displayName: "Zone ID",
      description: "Zone ID for Cloudflare API / wrangler operations",
      entries: [{ envKey: "CLOUDFLARE_ZONE_ID", outputKey: "zoneId" }],
    },
  ],
  postureChecks: [
    {
      id: "cloudflare-zone-paused",
      title: "Zone paused, proxy bypassed",
      severity: "high",
      category: "public-exposure",
      conditions: [{ fieldKey: "paused", when: "truthy" }],
      reason:
        "The zone is paused: traffic goes straight to your origin, bypassing Cloudflare's proxy, WAF and DDoS protection, and exposing origin IPs.",
    },
  ],
});
