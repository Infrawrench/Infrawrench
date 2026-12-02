import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  formatHostingReleaseNumber,
  formatHostingRelativeTime,
  hostingDeployStepLabel,
  hostingReleaseStatusLabel,
  hostingReleaseStatusTone,
  hostingStepStatusLabel,
  hostingStepTone,
  shortHostingSha,
  type HostingDeployStepState,
  type HostingRelease,
  type HostingTone,
} from "@infrawrench/client-core";
import { FormError, Sheet, SheetActions } from "@/components/form";
import { colors, radii, spacing } from "@/lib/theme";

export function toneColor(tone: HostingTone): string {
  switch (tone) {
    case "success":
      return colors.success;
    case "danger":
      return colors.danger;
    case "warning":
      return colors.warning;
    case "progress":
      return colors.accent;
    default:
      return colors.textFaint;
  }
}

/** A filled circle in a status's colour; its label is what a screen reader hears. */
export function StatusDot({ tone, label }: { tone: HostingTone; label: string }) {
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={[styles.dot, { backgroundColor: toneColor(tone) }]}
    />
  );
}

/** One segment per deploy step, coloured by its state: the release's progress at a glance. */
export function StepStrip({ steps }: { steps: readonly HostingDeployStepState[] }) {
  const label = steps
    .map((s) => `${hostingDeployStepLabel(s.step)}: ${hostingStepStatusLabel(s.status)}`)
    .join(", ");
  return (
    <View accessible accessibilityLabel={label} style={styles.strip}>
      {steps.map((s) => (
        <View
          key={s.step}
          style={[
            styles.segment,
            { backgroundColor: toneColor(hostingStepTone(s.status)) },
            s.status === "pending" || s.status === "skipped" ? { opacity: 0.35 } : null,
          ]}
        />
      ))}
    </View>
  );
}

/** `#14 · Live · a1b2c3d · 5 min ago`. */
export function releaseSubtitle(release: HostingRelease): string {
  const parts = [hostingReleaseStatusLabel(release.status)];
  const sha = shortHostingSha(release.commitSha);
  if (sha) parts.push(sha);
  parts.push(formatHostingRelativeTime(release.liveAt ?? release.createdAt));
  return parts.join(" · ");
}

export function ReleaseHeadline({ release }: { release: HostingRelease }) {
  const tone = hostingReleaseStatusTone(release.status);
  return (
    <View style={styles.headline}>
      <StatusDot tone={tone} label={hostingReleaseStatusLabel(release.status)} />
      <Text style={styles.number}>{formatHostingReleaseNumber(release.number)}</Text>
      <Text style={styles.headlineText} numberOfLines={1}>
        {release.commitMessage ?? releaseSubtitle(release)}
      </Text>
    </View>
  );
}

export type ReleaseAction = "rollback" | "promote";

const ACTION_COPY: Readonly<
  Record<ReleaseAction, { title: string; submit: string; describe: (n: string) => string }>
> = {
  rollback: {
    title: "Roll back",
    submit: "Roll back",
    describe: (n) =>
      `Serve release ${n} again, with its routes and variables. Traffic switches at once.`,
  },
  promote: {
    title: "Promote to production",
    submit: "Promote",
    describe: (n) => `Deploy release ${n}'s commit to production. It goes through a full deploy.`,
  },
};

/** The confirm sheet in front of a rollback or a promotion. */
export function ReleaseActionSheet({
  action,
  release,
  onClose,
  onConfirm,
}: {
  action: ReleaseAction;
  release: HostingRelease;
  onClose: () => void;
  onConfirm: () => Promise<unknown>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = ACTION_COPY[action];
  return (
    <Sheet
      visible
      title={copy.title}
      description={copy.describe(formatHostingReleaseNumber(release.number))}
      onClose={onClose}
      footer={
        <SheetActions
          onCancel={onClose}
          submitLabel={copy.submit}
          submitting={submitting}
          onSubmit={() => {
            setSubmitting(true);
            setError(null);
            onConfirm()
              .then(onClose)
              .catch((e: unknown) =>
                setError(e instanceof Error ? e.message : "That did not work. Try again."),
              )
              .finally(() => setSubmitting(false));
          }}
        />
      }
    >
      {release.commitMessage ? <Text style={styles.sheetLine}>{release.commitMessage}</Text> : null}
      <FormError message={error} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: 4 },
  strip: { flexDirection: "row", gap: 3 },
  segment: { flex: 1, height: 4, borderRadius: radii.sm },
  headline: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  number: { color: colors.text, fontSize: 15, fontWeight: "600" },
  headlineText: { color: colors.textSecondary, fontSize: 14, flex: 1 },
  sheetLine: { color: colors.textSecondary, fontSize: 13, marginBottom: spacing.sm },
});
