import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import {
  appendHostingLogPage,
  fetchHostingLogs,
  hostingLogLineText,
  sortHostingEnvironments,
  type HostingLogLine,
  type HostingLogQuery,
} from "@infrawrench/client-core";
import { Chip } from "@/components/form";
import { Button, EmptyView, ErrorView, LoadingView } from "@/components/ui";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { colors, spacing } from "@/lib/theme";
import { useHostingProject } from "./useHosting";

/** Lines kept on screen; older ones scroll away as newer pages arrive. */
const MAX_LINES = 1000;
const PAGE = 200;
const FOLLOW_MS = 3000;

type Level = NonNullable<HostingLogQuery["level"]>;
type Source = NonNullable<HostingLogQuery["source"]>;

const LEVELS: ReadonlyArray<{ value: Level | null; label: string }> = [
  { value: null, label: "All levels" },
  { value: "error", label: "Error" },
  { value: "warn", label: "Warn" },
  { value: "info", label: "Info" },
  { value: "debug", label: "Debug" },
];

const SOURCES: ReadonlyArray<{ value: Source | null; label: string }> = [
  { value: null, label: "All sources" },
  { value: "request", label: "Requests" },
  { value: "app", label: "App" },
  { value: "build", label: "Build" },
  { value: "deploy", label: "Deploy" },
];

const LEVEL_COLORS: Readonly<Record<HostingLogLine["level"], string>> = {
  error: colors.danger,
  warn: colors.warning,
  info: colors.textSecondary,
  debug: colors.textFaint,
};

function time(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleTimeString();
}

/**
 * An environment's logs: the newest page, then the server's cursor for what
 * arrived since (by hand with "Load newer", or every few seconds while
 * following). A filter starts over from the newest page.
 */
export function HostingLogsScreen({ projectId }: { projectId: string }) {
  const { api, orgId } = useOrgApi();
  const { environment: environmentParam } = useLocalSearchParams<{ environment?: string }>();
  const detail = useHostingProject(projectId);
  const environments = sortHostingEnvironments(detail.data?.environments ?? []);
  const environment =
    environments.find((e) => e.id === environmentParam) ??
    environments.find((e) => e.kind === "production") ??
    null;
  const environmentId = environment?.id ?? null;
  const services = detail.data?.services ?? [];

  const [level, setLevel] = useState<Level | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [lines, setLines] = useState<HostingLogLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef<string | null>(null);
  // A filter change bumps this, so a page asked for under the old filter is dropped.
  const generation = useRef(0);
  const busy = useRef(false);
  const scrollRef = useRef<ScrollView>(null);

  const filters = useCallback(
    (): HostingLogQuery => ({
      ...(level ? { level } : {}),
      ...(source ? { source } : {}),
      ...(serviceId ? { serviceId } : {}),
    }),
    [level, source, serviceId],
  );

  const loadNewest = useCallback(async () => {
    if (!environmentId) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchHostingLogs(api, orgId, projectId, environmentId, {
        ...filters(),
        limit: PAGE,
      });
      if (mine !== generation.current) return;
      cursor.current = page.cursor;
      setLines(page.lines);
    } catch (e) {
      if (mine === generation.current) {
        setError(e instanceof Error ? e.message : "Couldn't load logs.");
      }
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [api, orgId, projectId, environmentId, filters]);

  const loadNewer = useCallback(async () => {
    if (!environmentId || busy.current) return;
    if (!cursor.current) return loadNewest();
    const mine = generation.current;
    busy.current = true;
    try {
      const page = await fetchHostingLogs(api, orgId, projectId, environmentId, {
        ...filters(),
        after: cursor.current,
        limit: PAGE,
      });
      if (mine !== generation.current) return;
      cursor.current = page.cursor;
      if (page.lines.length > 0)
        setLines((held) => appendHostingLogPage(held, page.lines, MAX_LINES));
      setError(null);
    } catch (e) {
      if (mine === generation.current) {
        setError(e instanceof Error ? e.message : "Couldn't load newer lines.");
      }
    } finally {
      busy.current = false;
    }
  }, [api, orgId, projectId, environmentId, filters, loadNewest]);

  useEffect(() => {
    cursor.current = null;
    void loadNewest();
  }, [loadNewest]);

  useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => void loadNewer(), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [follow, loadNewer]);

  useEffect(() => {
    if (follow) scrollRef.current?.scrollToEnd({ animated: false });
  }, [lines, follow]);

  if (detail.isLoading) return <LoadingView />;
  if (detail.isError) {
    return (
      <ErrorView
        message={
          detail.error instanceof Error ? detail.error.message : "Couldn't load the project."
        }
        onRetry={() => void detail.refetch()}
      />
    );
  }
  if (!environment) return <EmptyView message="This project has no environments." />;

  return (
    <View style={styles.container}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.controls}
      >
        <Chip label="Follow" selected={follow} onPress={() => setFollow((v) => !v)} />
        {LEVELS.map((l) => (
          <Chip
            key={l.label}
            label={l.label}
            selected={level === l.value}
            onPress={() => setLevel(l.value)}
          />
        ))}
      </ScrollView>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.controls}
      >
        {SOURCES.map((s) => (
          <Chip
            key={s.label}
            label={s.label}
            selected={source === s.value}
            onPress={() => setSource(s.value)}
          />
        ))}
        {services.length > 1 ? (
          <>
            <Chip
              label="All services"
              selected={serviceId === null}
              onPress={() => setServiceId(null)}
            />
            {services.map((s) => (
              <Chip
                key={s.id}
                label={s.name}
                selected={serviceId === s.id}
                onPress={() => setServiceId(s.id)}
              />
            ))}
          </>
        ) : null}
      </ScrollView>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {loading && lines.length === 0 ? (
        <LoadingView />
      ) : (
        <ScrollView
          ref={scrollRef}
          style={styles.output}
          contentContainerStyle={styles.outputInner}
        >
          {lines.length === 0 ? <Text style={styles.empty}>No log lines.</Text> : null}
          {lines.map((line, i) => (
            <Text key={i} style={styles.line} selectable>
              <Text style={styles.meta}>{time(line.at)} </Text>
              <Text style={{ color: LEVEL_COLORS[line.level] ?? colors.textSecondary }}>
                {line.level.toUpperCase()}{" "}
              </Text>
              {line.serviceName ? <Text style={styles.meta}>{line.serviceName} </Text> : null}
              <Text style={styles.message}>{hostingLogLineText(line)}</Text>
            </Text>
          ))}
        </ScrollView>
      )}

      <View style={styles.footer}>
        <Text style={styles.meta}>{environment.name}</Text>
        {!follow ? (
          <Button label="Load newer" variant="secondary" onPress={() => void loadNewer()} />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  controls: {
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.sm,
    alignItems: "center",
  },
  error: {
    color: colors.danger,
    fontSize: 12,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  output: { flex: 1, backgroundColor: colors.surface, marginTop: spacing.sm },
  outputInner: { padding: spacing.md, gap: 2 },
  empty: { color: colors.textMuted, fontSize: 12 },
  line: { fontFamily: "monospace", fontSize: 11, lineHeight: 16 },
  meta: { color: colors.textFaint },
  message: { color: colors.textSecondary },
  footer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
});
