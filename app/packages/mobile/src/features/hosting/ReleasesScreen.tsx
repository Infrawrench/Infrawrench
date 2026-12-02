import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  hostingReleaseActions,
  sortHostingEnvironments,
  type HostingRelease,
} from "@infrawrench/client-core";
import { Button, Card, EmptyView, ErrorView, LoadingView, Screen } from "@/components/ui";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { useOrgPermissions } from "@/lib/permissions";
import { colors, spacing } from "@/lib/theme";
import {
  ReleaseActionSheet,
  ReleaseHeadline,
  StepStrip,
  releaseSubtitle,
  type ReleaseAction,
} from "./parts";
import {
  useHostingProject,
  useHostingReleases,
  usePromoteRelease,
  useRollbackRelease,
} from "./useHosting";

/**
 * An environment's releases, newest first, each with its status and its step
 * strip. A retained release inside its window can be rolled back to and a
 * preview's release promoted, both behind a confirm sheet and both only for
 * members with `hosting:deploy` (the server enforces it regardless).
 */
export function ReleasesScreen({ projectId }: { projectId: string }) {
  const router = useRouter();
  const { orgId } = useOrgApi();
  const { has } = useOrgPermissions();
  const { environment: environmentParam } = useLocalSearchParams<{ environment?: string }>();
  const detail = useHostingProject(projectId);
  const environments = sortHostingEnvironments(detail.data?.environments ?? []);
  const environment =
    environments.find((e) => e.id === environmentParam) ??
    environments.find((e) => e.kind === "production") ??
    null;
  const releases = useHostingReleases(projectId, environment?.id ?? null);
  const rollback = useRollbackRelease(projectId);
  const promote = usePromoteRelease(projectId);
  const [pending, setPending] = useState<{ action: ReleaseAction; release: HostingRelease } | null>(
    null,
  );
  const canDeploy = has("hosting:deploy");

  if (detail.isLoading || releases.isLoading) return <LoadingView />;
  if (detail.isError || releases.isError) {
    const error = detail.error ?? releases.error;
    return (
      <ErrorView
        message={error instanceof Error ? error.message : "Couldn't load releases."}
        onRetry={() => {
          void detail.refetch();
          void releases.refetch();
        }}
      />
    );
  }
  if (!environment) return <EmptyView message="This project has no environments." />;
  const list = releases.data ?? [];
  const now = Date.now();

  return (
    <Screen onRefresh={() => void releases.refetch()} refreshing={releases.isRefetching}>
      <Text style={styles.heading}>
        {environment.name}
        <Text style={styles.kind}>
          {environment.kind === "production" ? "  production" : "  preview"}
        </Text>
      </Text>
      {list.length === 0 ? (
        <Card>
          <Text style={styles.muted}>No releases yet.</Text>
        </Card>
      ) : null}
      {list.map((release) => {
        const actions = hostingReleaseActions(release, environment, now);
        return (
          <Card key={release.id}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Release ${release.number}, ${releaseSubtitle(release)}`}
              onPress={() =>
                router.push(`/org/${orgId}/hosting/${projectId}/release/${release.id}`)
              }
              style={{ gap: spacing.sm }}
            >
              <ReleaseHeadline release={release} />
              <StepStrip steps={release.steps} />
              <Text style={styles.muted}>{releaseSubtitle(release)}</Text>
            </Pressable>
            {canDeploy && (actions.rollback || actions.promote) ? (
              <View style={styles.actions}>
                {actions.rollback ? (
                  <Button
                    label="Roll back"
                    variant="secondary"
                    onPress={() => setPending({ action: "rollback", release })}
                  />
                ) : null}
                {actions.promote ? (
                  <Button
                    label="Promote"
                    variant="secondary"
                    onPress={() => setPending({ action: "promote", release })}
                  />
                ) : null}
              </View>
            ) : null}
          </Card>
        );
      })}
      {pending ? (
        <ReleaseActionSheet
          action={pending.action}
          release={pending.release}
          onClose={() => setPending(null)}
          onConfirm={() =>
            pending.action === "rollback"
              ? rollback.mutateAsync(pending.release.id)
              : promote.mutateAsync(pending.release.id)
          }
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { color: colors.text, fontSize: 17, fontWeight: "600" },
  kind: { color: colors.textMuted, fontSize: 13, fontWeight: "400" },
  muted: { color: colors.textMuted, fontSize: 12 },
  actions: { flexDirection: "row", gap: spacing.sm },
});
