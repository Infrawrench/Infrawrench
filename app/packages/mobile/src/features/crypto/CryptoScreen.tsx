import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import {
  QUANTUM_STATUSES,
  type CryptoAssetRow,
  type CryptoAssetSource,
  type CryptoDeadlineSet,
  type CryptoEndpoint,
  type CryptoEndpointStatus,
  type CryptoPriority,
  type CryptoUsage,
  type QuantumStatus,
} from "@infrawrench/client-core";
import { Card, EmptyView, ErrorView, LoadingView, Screen, SectionTitle } from "@/components/ui";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { colors, radii, spacing } from "@/lib/theme";
import {
  TOP_VULNERABLE_ASSETS,
  useCryptoEndpoints,
  useCryptoSummary,
  useVulnerableCryptoAssets,
} from "./useCrypto";

const STATUS_LABELS: Record<QuantumStatus, string> = {
  vulnerable: "Vulnerable",
  hybrid: "Hybrid",
  pq: "Post-quantum",
  "not-affected": "Not affected",
  unknown: "Unknown",
};

/** Unknown is amber, never the muted grey of "fine": it has not been read. */
const STATUS_COLORS: Record<QuantumStatus, string> = {
  vulnerable: colors.danger,
  unknown: colors.warning,
  hybrid: colors.accent,
  pq: colors.success,
  "not-affected": colors.textMuted,
};

const ENDPOINT_STATUS_LABELS: Record<CryptoEndpointStatus, string> = {
  vulnerable: "Vulnerable",
  unknown: "Unknown",
  hybrid: "Hybrid",
  pq: "Post-quantum",
  unreachable: "Unreachable",
  "not-probed": "Not probed yet",
};

const ENDPOINT_STATUS_COLORS: Record<CryptoEndpointStatus, string> = {
  vulnerable: colors.danger,
  unknown: colors.warning,
  hybrid: colors.accent,
  pq: colors.success,
  unreachable: colors.textSecondary,
  "not-probed": colors.textMuted,
};

const PRIORITY_LABELS: Record<CryptoPriority, string> = {
  1: "Key exchange and encryption",
  2: "Certificates, SSH host keys and stored keys",
  3: "Short-lived signatures",
  4: "Hybrid, post-quantum and library signals",
};
const PRIORITIES: readonly CryptoPriority[] = [1, 2, 3, 4];

const USAGE_LABELS: Record<CryptoUsage, string> = {
  "key-exchange": "Key exchange",
  encryption: "Encryption",
  signature: "Signature",
  certificate: "Certificate",
  "stored-key": "Stored key",
  "ssh-host-key": "SSH host key",
  "ssh-user-key": "SSH user key",
  library: "Library",
};

/** Where an asset was seen. Static and AI findings always say which they are. */
const SOURCE_LABELS: Record<CryptoAssetSource, string> = {
  infrastructure: "Synced resource",
  endpoint: "Endpoint probe",
  "held-key": "Held key",
  static: "Static analysis",
  ai: "AI analysis",
  "code-scanning": "Code scanning",
};

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** A published date as the documents print it; read as UTC so the day does not shift. */
function publishedDate(value: string): string {
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (month) {
    return new Date(Date.UTC(Number(month[1]), Number(month[2]) - 1, 1)).toLocaleDateString(
      undefined,
      { year: "numeric", month: "long", timeZone: "UTC" },
    );
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Quantum readiness; the native counterpart of the web and desktop tab,
 * read-only: the counts, the published deadlines with their sources, the most
 * urgent vulnerable assets and the endpoints' states.
 *
 * Dismissing an asset, editing the endpoint list, probing and the settings
 * stay on web and desktop. Each section comes from its own request and
 * renders its own loading and error states, so one can fail without taking
 * the others with it.
 */
export function CryptoScreen() {
  const router = useRouter();
  const { orgId } = useOrgApi();
  const summary = useCryptoSummary();
  const assets = useVulnerableCryptoAssets();
  const endpoints = useCryptoEndpoints();

  const refresh = () => {
    void summary.refetch();
    void assets.refetch();
    void endpoints.refetch();
  };

  return (
    <Screen
      onRefresh={refresh}
      refreshing={summary.isRefetching || assets.isRefetching || endpoints.isRefetching}
    >
      {summary.isLoading ? (
        <LoadingView />
      ) : summary.isError || !summary.data ? (
        <ErrorView
          message={message(summary.error, "Couldn't load the inventory.")}
          onRetry={() => void summary.refetch()}
        />
      ) : (
        <>
          <View style={styles.chips}>
            {QUANTUM_STATUSES.map((status) => (
              // Every status has a chip, zero or not: an unread asset is
              // counted as unknown and never left out.
              <View key={status} style={styles.chip}>
                <Text style={[styles.chipCount, { color: STATUS_COLORS[status] }]}>
                  {summary.data.counts.byStatus[status]}
                </Text>
                <Text style={styles.chipLabel}>{STATUS_LABELS[status]}</Text>
              </View>
            ))}
          </View>

          <SectionTitle>By priority</SectionTitle>
          <Card list>
            {PRIORITIES.map((priority) => (
              <View key={priority} style={styles.row}>
                <View style={styles.rowMain}>
                  <Text style={styles.title}>
                    {priority}: {PRIORITY_LABELS[priority]}
                  </Text>
                </View>
                <Text style={styles.count}>{summary.data.counts.byPriority[priority]}</Text>
              </View>
            ))}
          </Card>
          {summary.data.dismissedCount > 0 && (
            <Text style={styles.footnote}>
              {summary.data.dismissedCount === 1
                ? "1 dismissed asset is not counted."
                : `${summary.data.dismissedCount} dismissed assets are not counted.`}
            </Text>
          )}

          <SectionTitle>Timeline</SectionTitle>
          <Card>
            <Text style={styles.title}>RSA and elliptic-curve cryptography</Text>
            {summary.data.timeline.nist.milestones.map((milestone) => (
              <Text key={`${milestone.year}:${milestone.action}`} style={styles.subtitle}>
                {milestone.action === "deprecated" ? "Deprecated" : "Disallowed"} after{" "}
                {milestone.year}
              </Text>
            ))}
            <SourceLink source={summary.data.timeline.nist.source} />
          </Card>
          <DeadlineCard set={summary.data.timeline.usFederal} />
          <DeadlineCard set={summary.data.timeline.cnsa} />
        </>
      )}

      <SectionTitle>Most urgent vulnerable assets</SectionTitle>
      {assets.isLoading ? (
        <LoadingView />
      ) : assets.isError || !assets.data ? (
        <ErrorView
          message={message(assets.error, "Couldn't load the assets.")}
          onRetry={() => void assets.refetch()}
        />
      ) : assets.data.assets.length === 0 ? (
        <EmptyView message="No vulnerable assets." />
      ) : (
        <>
          <Card list>
            {assets.data.assets.map((asset) => (
              <AssetRow
                key={asset.key}
                asset={asset}
                onOpen={
                  asset.location.kind === "resource"
                    ? () => {
                        if (asset.location.kind !== "resource") return;
                        const { pluginId, resourceTypeId, resourceId, accountId } = asset.location;
                        router.push(
                          `/org/${orgId}/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(
                            resourceTypeId,
                          )}/${encodeURIComponent(resourceId)}?accountId=${encodeURIComponent(
                            accountId,
                          )}`,
                        );
                      }
                    : undefined
                }
              />
            ))}
          </Card>
          {assets.data.totalCount > assets.data.assets.length && (
            <Text style={styles.footnote}>
              Showing the {Math.min(TOP_VULNERABLE_ASSETS, assets.data.assets.length)} most urgent
              of {assets.data.totalCount}.
            </Text>
          )}
        </>
      )}

      <SectionTitle>Endpoints</SectionTitle>
      {endpoints.isLoading ? (
        <LoadingView />
      ) : endpoints.isError || !endpoints.data ? (
        <ErrorView
          message={message(endpoints.error, "Couldn't load the endpoints.")}
          onRetry={() => void endpoints.refetch()}
        />
      ) : endpoints.data.endpoints.length === 0 ? (
        <EmptyView message="No endpoints yet." />
      ) : (
        <>
          {!endpoints.data.probingEnabled && (
            <Text style={styles.footnote}>
              Probing is off. What earlier probes saw is still shown.
            </Text>
          )}
          <Card list>
            {endpoints.data.endpoints.map((endpoint) => (
              <EndpointRow key={endpoint.id} endpoint={endpoint} />
            ))}
          </Card>
        </>
      )}

      <Text style={styles.footnote}>
        Dismiss assets, edit endpoints, probe and change settings from Infrawrench on web or
        desktop.
      </Text>
    </Screen>
  );
}

/** The document a set of dates comes from, as a link out. Always shown with the dates. */
function SourceLink({ source }: { source: CryptoDeadlineSet["source"] }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Source: ${source.name}`}
      onPress={() => void Linking.openURL(source.url)}
      hitSlop={8}
    >
      <Text style={styles.link}>
        Source: {source.name} ({publishedDate(source.published)})
      </Text>
    </Pressable>
  );
}

function DeadlineCard({ set }: { set: CryptoDeadlineSet }) {
  return (
    <Card>
      <Text style={styles.title}>{set.scope}</Text>
      {set.milestones.map((milestone) => (
        <Text key={`${milestone.date}:${milestone.action}`} style={styles.subtitle}>
          {publishedDate(milestone.date)}: {milestone.action}
        </Text>
      ))}
      <SourceLink source={set.source} />
    </Card>
  );
}

/** Where an asset is, in one line. */
function locationLine(asset: CryptoAssetRow): string {
  const location = asset.location;
  switch (location.kind) {
    case "resource":
      return location.displayName ?? location.resourceId;
    case "endpoint":
      return `${location.host}:${location.port}`;
    case "held-key":
      return location.label ?? location.id;
    case "file":
      return `${location.path}:${location.line}`;
  }
}

function AssetRow({ asset, onOpen }: { asset: CryptoAssetRow; onOpen: (() => void) | undefined }) {
  const account = asset.detail.accountName;
  const context = [
    USAGE_LABELS[asset.usage],
    SOURCE_LABELS[asset.source],
    typeof account === "string" ? account : null,
  ].filter((part): part is string => part !== null);
  const body = (
    <>
      <View style={styles.rowMain}>
        <Text style={styles.title} numberOfLines={1}>
          {locationLine(asset)}
        </Text>
        <Text style={styles.subtitle} numberOfLines={2}>
          {asset.label} · {context.join(" · ")}
        </Text>
      </View>
      <View style={styles.rowEnd}>
        <Text style={[styles.status, { color: STATUS_COLORS[asset.status] }]}>
          {STATUS_LABELS[asset.status]}
        </Text>
        <Text style={styles.reason}>Priority {asset.priority}</Text>
      </View>
    </>
  );
  if (!onOpen) return <View style={styles.row}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${locationLine(asset)}, ${asset.label}, ${STATUS_LABELS[asset.status]}`}
      onPress={onOpen}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {body}
    </Pressable>
  );
}

function EndpointRow({ endpoint }: { endpoint: CryptoEndpoint }) {
  const probe = endpoint.latestProbe;
  const seen = [
    probe?.tlsVersion,
    probe?.negotiatedGroup,
    probe?.certificate
      ? [probe.certificate.algorithm, probe.certificate.keySize ?? probe.certificate.curve]
          .filter((part) => part != null)
          .join(" ")
      : null,
    probe?.ssh?.kexAlgorithms[0],
  ].filter((part): part is string => typeof part === "string" && part !== "");
  const checked =
    probe && !Number.isNaN(Date.parse(probe.checkedAt))
      ? `Checked ${new Date(probe.checkedAt).toLocaleDateString()}`
      : null;
  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={styles.title} numberOfLines={1}>
          {endpoint.host}:{endpoint.port}
        </Text>
        <Text style={styles.subtitle} numberOfLines={2}>
          {[
            endpoint.protocol.toUpperCase(),
            endpoint.origin === "manual" ? "Added by hand" : "Discovered",
            endpoint.enabled ? null : "Off",
            checked,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </Text>
        {seen.length > 0 && (
          <Text style={styles.reason} numberOfLines={2}>
            {seen.join(" · ")}
          </Text>
        )}
      </View>
      <Text style={[styles.status, { color: ENDPOINT_STATUS_COLORS[endpoint.status] }]}>
        {ENDPOINT_STATUS_LABELS[endpoint.status]}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: spacing.xs,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
  },
  chipCount: { fontSize: 14, fontWeight: "700" },
  chipLabel: { color: colors.textMuted, fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 10 },
  rowPressed: { backgroundColor: colors.surfaceOverlay },
  rowMain: { flex: 1, gap: 2 },
  rowEnd: { alignItems: "flex-end", gap: 4 },
  title: { color: colors.text, fontSize: 15, fontWeight: "500" },
  subtitle: { color: colors.textMuted, fontSize: 12 },
  reason: { color: colors.textFaint, fontSize: 11 },
  count: { color: colors.textSecondary, fontSize: 15, fontWeight: "600" },
  status: { fontSize: 13, fontWeight: "600" },
  footnote: { color: colors.textFaint, fontSize: 11 },
  link: { color: colors.accent, fontSize: 12, marginTop: spacing.xs },
});
