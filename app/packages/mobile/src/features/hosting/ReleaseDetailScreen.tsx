import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  formatHostingDuration,
  formatHostingReleaseNumber,
  formatHostingRelativeTime,
  hostingDeployStepLabel,
  hostingPlacementLabel,
  hostingPlanLines,
  hostingReleaseActions,
  hostingReleaseDurationMs,
  hostingReleaseStatusLabel,
  hostingReleaseStatusTone,
  hostingRuntimeLabel,
  hostingStepStatusLabel,
  hostingStepTone,
  hostingTargetStatusLabel,
  hostingTargetStatusTone,
  shortHostingSha,
  summarizeHostingPlan,
} from "@infrawrench/client-core";
import {
  Button,
  Card,
  ErrorView,
  LoadingView,
  RowGroup,
  Screen,
  SectionTitle,
} from "@/components/ui";
import { useOrgPermissions } from "@/lib/permissions";
import { colors, spacing } from "@/lib/theme";
import { ReleaseActionSheet, StatusDot, type ReleaseAction } from "./parts";
import {
  useAccountNames,
  useHostingProject,
  useHostingRelease,
  usePromoteRelease,
  useRollbackRelease,
} from "./useHosting";

const TRIGGER_LABELS: Readonly<Record<string, string>> = {
  push: "Push",
  manual: "Deployed by hand",
  rollback: "Rollback",
  cli: "CLI",
  promote: "Promotion",
};

/** One release: its steps, where each service went, and what its plan changed. */
export function ReleaseDetailScreen({
  projectId,
  releaseId,
}: {
  projectId: string;
  releaseId: string;
}) {
  const { has } = useOrgPermissions();
  const release = useHostingRelease(projectId, releaseId);
  const detail = useHostingProject(projectId);
  const accountNames = useAccountNames();
  const rollback = useRollbackRelease(projectId);
  const promote = usePromoteRelease(projectId);
  const [pending, setPending] = useState<ReleaseAction | null>(null);
  const [showPlan, setShowPlan] = useState(false);

  if (release.isLoading) return <LoadingView />;
  if (release.isError || !release.data) {
    return (
      <ErrorView
        message={
          release.error instanceof Error ? release.error.message : "Couldn't load the release."
        }
        onRetry={() => void release.refetch()}
      />
    );
  }

  const r = release.data;
  const environment = detail.data?.environments.find((e) => e.id === r.environmentId) ?? null;
  const actions = environment
    ? hostingReleaseActions(r, environment, Date.now())
    : { rollback: false, promote: false };
  const canDeploy = has("hosting:deploy");
  const duration = hostingReleaseDurationMs(r.steps);
  const sha = shortHostingSha(r.commitSha);
  const facts = [
    TRIGGER_LABELS[r.trigger] ?? r.trigger,
    r.createdBy,
    r.branch,
    sha,
    `started ${formatHostingRelativeTime(r.createdAt)}`,
    duration !== null ? `took ${formatHostingDuration(duration)}` : null,
  ].filter((part): part is string => Boolean(part));
  const planLines = r.plan ? hostingPlanLines(r.plan) : [];

  return (
    <Screen
      onRefresh={() => {
        void release.refetch();
        void detail.refetch();
      }}
      refreshing={release.isRefetching}
    >
      <View style={{ gap: spacing.xs }}>
        <View style={styles.line}>
          <StatusDot
            tone={hostingReleaseStatusTone(r.status)}
            label={hostingReleaseStatusLabel(r.status)}
          />
          <Text style={styles.heading}>
            {formatHostingReleaseNumber(r.number)} {hostingReleaseStatusLabel(r.status)}
          </Text>
        </View>
        {environment ? <Text style={styles.muted}>{environment.name}</Text> : null}
        {r.commitMessage ? <Text style={styles.body}>{r.commitMessage}</Text> : null}
        <Text style={styles.muted}>{facts.join(" · ")}</Text>
        {r.liveAt ? (
          <Text style={styles.muted}>Went live {formatHostingRelativeTime(r.liveAt)}</Text>
        ) : null}
        {r.status === "retained" && r.retainedUntil ? (
          <Text style={styles.muted}>
            Retained until {new Date(r.retainedUntil).toLocaleString()}
          </Text>
        ) : null}
      </View>

      {canDeploy && (actions.rollback || actions.promote) ? (
        <View style={styles.actions}>
          {actions.rollback ? (
            <Button label="Roll back to this release" onPress={() => setPending("rollback")} />
          ) : null}
          {actions.promote ? (
            <Button label="Promote to production" onPress={() => setPending("promote")} />
          ) : null}
        </View>
      ) : null}

      <SectionTitle>Steps</SectionTitle>
      <Card>
        <RowGroup>
          {r.steps.map((step) => (
            <View key={step.step} style={styles.block}>
              <View style={styles.line}>
                <StatusDot
                  tone={hostingStepTone(step.status)}
                  label={hostingStepStatusLabel(step.status)}
                />
                <Text style={styles.title}>{hostingDeployStepLabel(step.step)}</Text>
                <Text style={styles.faint}>{hostingStepStatusLabel(step.status)}</Text>
              </View>
              {step.message ? (
                <Text style={step.status === "failed" ? styles.error : styles.muted}>
                  {step.message}
                </Text>
              ) : null}
            </View>
          ))}
        </RowGroup>
      </Card>

      {r.targets.length > 0 ? (
        <>
          <SectionTitle>Targets</SectionTitle>
          <Card>
            <RowGroup>
              {r.targets.map((t) => (
                <View key={`${t.serviceId}:${t.placementKey}`} style={styles.block}>
                  <View style={styles.line}>
                    <StatusDot
                      tone={hostingTargetStatusTone(t.status)}
                      label={hostingTargetStatusLabel(t.status)}
                    />
                    <Text style={styles.title}>{t.serviceName}</Text>
                    <Text style={styles.faint}>{hostingTargetStatusLabel(t.status)}</Text>
                  </View>
                  <Text style={styles.muted}>
                    {[
                      hostingPlacementLabel(
                        t.placement.kind === "infrawrench"
                          ? { kind: "infrawrench" }
                          : { ...t.placement, region: null },
                        accountNames,
                      ),
                      hostingRuntimeLabel(t.runtime),
                      t.region,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  {t.message ? (
                    <Text style={t.status === "unhealthy" ? styles.error : styles.muted}>
                      {t.message}
                    </Text>
                  ) : null}
                </View>
              ))}
            </RowGroup>
          </Card>
        </>
      ) : null}

      <SectionTitle>Plan</SectionTitle>
      <Card>
        {r.plan ? (
          <>
            <Text style={styles.body}>{summarizeHostingPlan(r.plan)}</Text>
            {planLines.length > 0 ? (
              <Button
                label={showPlan ? "Hide changes" : `Show ${planLines.length} changes`}
                variant="secondary"
                onPress={() => setShowPlan((v) => !v)}
              />
            ) : null}
            {showPlan
              ? planLines.map((line, i) => (
                  <Text
                    key={i}
                    style={line.startsWith("Refused") ? styles.error : styles.mono}
                    selectable
                  >
                    {line}
                  </Text>
                ))
              : null}
          </>
        ) : (
          <Text style={styles.muted}>No plan yet.</Text>
        )}
      </Card>

      {pending ? (
        <ReleaseActionSheet
          action={pending}
          release={r}
          onClose={() => setPending(null)}
          onConfirm={() =>
            pending === "rollback" ? rollback.mutateAsync(r.id) : promote.mutateAsync(r.id)
          }
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { color: colors.text, fontSize: 19, fontWeight: "600" },
  title: { color: colors.text, fontSize: 14, fontWeight: "500", flex: 1 },
  body: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  muted: { color: colors.textMuted, fontSize: 12, lineHeight: 17 },
  faint: { color: colors.textFaint, fontSize: 12 },
  error: { color: colors.danger, fontSize: 12, lineHeight: 17 },
  mono: { color: colors.textSecondary, fontSize: 12, fontFamily: "monospace", lineHeight: 17 },
  line: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  block: { gap: 3, paddingVertical: spacing.sm },
  actions: { gap: spacing.sm },
});
