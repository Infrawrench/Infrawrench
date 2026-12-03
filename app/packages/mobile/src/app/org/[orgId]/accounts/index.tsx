import { Text } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { useOrgPermissions } from "@/lib/permissions";
import { Card, EmptyView, ErrorView, LoadingView, Row, Screen } from "@/components/ui";
import { colors } from "@/lib/theme";
import type { Account } from "@infrawrench/client-core";

export default function AccountsScreen() {
  const router = useRouter();
  const { api, orgId } = useOrgApi();
  const { has } = useOrgPermissions();

  const accounts = useQuery({
    queryKey: ["accounts", orgId],
    queryFn: () => api.org<Account[]>(orgId, "/accounts"),
  });

  if (accounts.isLoading) return <LoadingView />;
  if (accounts.isError) {
    return (
      <ErrorView
        message={accounts.error instanceof Error ? accounts.error.message : "Failed to load"}
        onRetry={() => void accounts.refetch()}
      />
    );
  }

  const list = accounts.data ?? [];

  return (
    <Screen onRefresh={() => void accounts.refetch()} refreshing={accounts.isRefetching}>
      {/*
        The change timeline, expiry feed and log workspace are org-wide but
        they are about resources, so they hang off this tab rather than earning
        tabs of their own: the tab bar is already at the width where labels
        ellipsize. They render even with zero accounts connected: saved log
        queries and the change feed are org rows, not per-account state.
      */}
      <Card list>
        <Row
          title="Changes"
          subtitle="What appeared, changed or disappeared"
          onPress={() => router.push(`/org/${orgId}/changes`)}
        />
        <Row
          title="Expiring soon"
          subtitle="Certs, domains, tokens and keys with deadlines"
          onPress={() => router.push(`/org/${orgId}/expiring`)}
        />
        <Row
          title="Posture"
          subtitle="Public buckets, world-open ingress, unencrypted disks"
          onPress={() => router.push(`/org/${orgId}/posture`)}
        />
        <Row
          title="Quantum readiness"
          subtitle="RSA and elliptic-curve cryptography in use"
          onPress={() => router.push(`/org/${orgId}/crypto`)}
        />
        <Row
          title="Vulnerabilities"
          subtitle="Scanner findings, joined to what is running"
          onPress={() => router.push(`/org/${orgId}/vulnerabilities`)}
        />
        <Row
          title="Compliance"
          subtitle="SOC 2 and ISO 27001 controls, with the evidence behind them"
          onPress={() => router.push(`/org/${orgId}/compliance`)}
        />
        <Row
          title="Domains"
          subtitle="Every DNS zone and record, with dangling targets flagged"
          onPress={() => router.push(`/org/${orgId}/dns`)}
        />
        <Row
          title="Incidents"
          subtitle="Declare, read the timeline, add a note"
          onPress={() => router.push(`/org/${orgId}/incidents`)}
        />
        <Row
          title="Probes"
          subtitle="Uptime checks from outside your infra, and scheduled-job heartbeats"
          onPress={() => router.push(`/org/${orgId}/probes`)}
        />
        <Row
          title="SLOs"
          subtitle="Error budgets and burn rates for your objectives"
          onPress={() => router.push(`/org/${orgId}/slos`)}
        />
        <Row
          title="Services"
          subtitle="Resources grouped by service, with owners and scorecards"
          onPress={() => router.push(`/org/${orgId}/services`)}
        />
        <Row
          title="Delivery"
          subtitle="Deploy frequency, lead time, failure rate and time to restore"
          onPress={() => router.push(`/org/${orgId}/delivery`)}
        />
        {has("hosting:read") ? (
          <Row
            title="Hosting"
            subtitle="Projects, releases, rollback and logs"
            onPress={() => router.push(`/org/${orgId}/hosting`)}
          />
        ) : null}
        {has("git:read") ? (
          <Row
            title="Git"
            subtitle="Repositories on git.infrawrench.com"
            right={<Text style={{ color: colors.textMuted, fontSize: 13 }}>Beta</Text>}
            onPress={() => router.push(`/org/${orgId}/git`)}
          />
        ) : null}
        <Row
          title="Log workspace"
          subtitle="Saved multi-resource log tails and match alerts"
          onPress={() => router.push(`/org/${orgId}/log-workspaces`)}
        />
      </Card>
      {list.length === 0 ? (
        <EmptyView message="No accounts connected. Add provider accounts on the web or desktop app." />
      ) : (
        <Card list>
          {list.map((a) => (
            <Row
              key={a.id}
              title={a.displayName}
              subtitle={
                a.oauthStatus === "reconnect_required"
                  ? `Reconnect needed · ${a.pluginId}`
                  : a.pluginId
              }
              onPress={() => router.push(`/org/${orgId}/accounts/${a.id}`)}
            />
          ))}
        </Card>
      )}
    </Screen>
  );
}
