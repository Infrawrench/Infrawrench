import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  hostingOutline,
  sortHostingEnvironments,
  type HostingOutlineDatabase,
  type HostingOutlineService,
} from "@infrawrench/client-core";
import {
  Card,
  ErrorView,
  LoadingView,
  Row,
  RowGroup,
  Screen,
  SectionTitle,
  TabStrip,
} from "@/components/ui";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { colors, spacing } from "@/lib/theme";
import { ReleaseHeadline, StatusDot, StepStrip, releaseSubtitle } from "./parts";
import { useAccountNames, useHostingProject } from "./useHosting";

/**
 * One project: an environment switcher, the newest release, and the canvas
 * as a list (the internet and its routes, each service with where it runs
 * and how it is doing, each database with what uses it). Read-only: editing
 * services, routes, variables and domains is a web and desktop task.
 */
export function ProjectScreen({ projectId }: { projectId: string }) {
  const router = useRouter();
  const { orgId } = useOrgApi();
  const { environment: environmentParam } = useLocalSearchParams<{ environment?: string }>();
  const detail = useHostingProject(projectId);
  const accountNames = useAccountNames();

  if (detail.isLoading) return <LoadingView />;
  if (detail.isError || !detail.data) {
    return (
      <ErrorView
        message={
          detail.error instanceof Error ? detail.error.message : "Couldn't load the project."
        }
        onRetry={() => void detail.refetch()}
      />
    );
  }

  const data = detail.data;
  const environments = sortHostingEnvironments(data.environments);
  const environment =
    environments.find((e) => e.id === environmentParam) ??
    environments.find((e) => e.kind === "production") ??
    environments[0] ??
    null;
  const outline = hostingOutline(data, environment?.id ?? null, accountNames);
  const base = `/org/${orgId}/hosting/${projectId}`;
  const envQuery = environment ? `?environment=${encodeURIComponent(environment.id)}` : "";

  return (
    <Screen onRefresh={() => void detail.refetch()} refreshing={detail.isRefetching}>
      <View style={{ gap: spacing.xs }}>
        <Text style={styles.heading}>{data.project.name}</Text>
        {data.project.repository ? (
          <Text style={styles.muted}>
            {data.project.repository} · {data.project.productionBranch}
          </Text>
        ) : null}
      </View>

      {environments.length > 1 ? (
        <TabStrip
          tabs={environments.map((e) => ({ id: e.id, label: e.name }))}
          value={environment?.id ?? ""}
          onChange={(id) => router.setParams({ environment: id })}
        />
      ) : null}

      {environment ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open ${environment.url}`}
          onPress={() => void Linking.openURL(environment.url)}
        >
          <Text style={styles.link} numberOfLines={1}>
            {environment.url.replace(/^https?:\/\//, "")}
          </Text>
        </Pressable>
      ) : null}

      {outline.release ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the newest release"
          onPress={() => router.push(`${base}/release/${outline.release!.id}`)}
        >
          <Card>
            <ReleaseHeadline release={outline.release} />
            <StepStrip steps={outline.release.steps} />
            <Text style={styles.muted}>{releaseSubtitle(outline.release)}</Text>
          </Card>
        </Pressable>
      ) : (
        <Card>
          <Text style={styles.muted}>Nothing deployed to this environment yet.</Text>
        </Card>
      )}

      {environment ? (
        <Card list>
          <Row
            title="Releases"
            subtitle="Status, steps, rollback and promotion"
            onPress={() => router.push(`${base}/releases${envQuery}`)}
          />
          <Row
            title="Logs"
            subtitle="Request and app logs"
            onPress={() => router.push(`${base}/logs${envQuery}`)}
          />
        </Card>
      ) : null}

      <SectionTitle>Internet</SectionTitle>
      <Card>
        {outline.internet.domains.length === 0 && outline.internet.routes.length === 0 ? (
          <Text style={styles.muted}>No domains or routes.</Text>
        ) : null}
        {outline.internet.domains.map((d) => (
          <View key={d.hostname} style={styles.line}>
            <StatusDot
              tone={
                d.status === "active" ? "success" : d.status === "failed" ? "danger" : "progress"
              }
              label={d.status}
            />
            <Text style={styles.body} numberOfLines={1}>
              {d.hostname}
            </Text>
            {d.custom ? <Text style={styles.faint}>custom</Text> : null}
          </View>
        ))}
        {outline.internet.routes.length > 0 ? (
          <Text style={styles.muted}>Routes: {outline.internet.routes.join("  ")}</Text>
        ) : null}
      </Card>

      <SectionTitle>Services</SectionTitle>
      {outline.services.length === 0 ? (
        <Card>
          <Text style={styles.muted}>No services.</Text>
        </Card>
      ) : (
        <Card>
          <RowGroup>
            {outline.services.map((s) => (
              <ServiceBlock key={s.id} service={s} />
            ))}
          </RowGroup>
        </Card>
      )}

      {outline.databases.length > 0 ? (
        <>
          <SectionTitle>Databases</SectionTitle>
          <Card>
            <RowGroup>
              {outline.databases.map((d) => (
                <DatabaseBlock key={d.id} database={d} />
              ))}
            </RowGroup>
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function ServiceBlock({ service }: { service: HostingOutlineService }) {
  const where = [service.placement, service.region].filter(Boolean).join(" · ");
  return (
    <View style={styles.block}>
      <View style={styles.line}>
        <StatusDot tone={service.status.tone} label={service.status.label} />
        <Text style={styles.title} numberOfLines={1}>
          {service.name}
        </Text>
        <Text style={styles.faint}>{service.status.label}</Text>
      </View>
      <Text style={styles.muted}>
        {service.shape} · {where}
        {service.crossPlacement ? " · also routed elsewhere" : ""}
      </Text>
      {service.scaling ? <Text style={styles.muted}>{service.scaling}</Text> : null}
      {service.routes.length > 0 ? (
        <Text style={styles.muted}>From the internet: {service.routes.join("  ")}</Text>
      ) : null}
      {service.databases.length > 0 ? (
        <Text style={styles.muted}>Uses {service.databases.join(", ")}</Text>
      ) : null}
    </View>
  );
}

function DatabaseBlock({ database }: { database: HostingOutlineDatabase }) {
  return (
    <View style={styles.block}>
      <View style={styles.line}>
        <StatusDot tone={database.status.tone} label={database.status.label} />
        <Text style={styles.title} numberOfLines={1}>
          {database.name}
        </Text>
        <Text style={styles.faint}>{database.status.label}</Text>
      </View>
      <Text style={styles.muted}>
        {[database.kind, database.source, database.region].filter(Boolean).join(" · ")}
      </Text>
      {database.usedBy.length > 0 ? (
        <Text style={styles.muted}>Used by {database.usedBy.join(", ")}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { color: colors.text, fontSize: 19, fontWeight: "600" },
  title: { color: colors.text, fontSize: 15, fontWeight: "500", flex: 1 },
  body: { color: colors.textSecondary, fontSize: 14, flex: 1 },
  muted: { color: colors.textMuted, fontSize: 12, lineHeight: 17 },
  faint: { color: colors.textFaint, fontSize: 12 },
  link: { color: colors.accent, fontSize: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  block: { gap: 3, paddingVertical: spacing.sm },
});
