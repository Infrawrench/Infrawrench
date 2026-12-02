import { useRouter } from "expo-router";
import {
  formatHostingReleaseNumber,
  hostingReleaseStatusLabel,
  hostingReleaseStatusTone,
  type HostingProjectSummary,
} from "@infrawrench/client-core";
import { Card, EmptyView, ErrorView, LoadingView, Row, Screen } from "@/components/ui";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { StatusDot } from "./parts";
import { useHostingProjects } from "./useHosting";

function subtitle(summary: HostingProjectSummary): string {
  const production = summary.production;
  const counts = `${summary.serviceCount} service${summary.serviceCount === 1 ? "" : "s"}`;
  if (!production) return counts;
  const host = production.url.replace(/^https?:\/\//, "");
  if (production.releaseNumber === null || production.releaseStatus === null) {
    return `${host} · ${counts}`;
  }
  return `${host} · ${formatHostingReleaseNumber(production.releaseNumber)} ${hostingReleaseStatusLabel(production.releaseStatus).toLowerCase()}`;
}

/** Every hosting project in the org, with production's URL and release. */
export function HostingProjectsScreen() {
  const router = useRouter();
  const { orgId } = useOrgApi();
  const projects = useHostingProjects();

  if (projects.isLoading) return <LoadingView />;
  if (projects.isError) {
    return (
      <ErrorView
        message={
          projects.error instanceof Error ? projects.error.message : "Couldn't load projects."
        }
        onRetry={() => void projects.refetch()}
      />
    );
  }
  const list = projects.data ?? [];
  if (list.length === 0) {
    return <EmptyView message="No hosting projects. Create one on the web or desktop app." />;
  }

  return (
    <Screen onRefresh={() => void projects.refetch()} refreshing={projects.isRefetching}>
      <Card list>
        {list.map((summary) => {
          const status = summary.production?.releaseStatus ?? null;
          return (
            <Row
              key={summary.project.id}
              title={summary.project.name}
              subtitle={subtitle(summary)}
              right={
                status ? (
                  <StatusDot
                    tone={hostingReleaseStatusTone(status)}
                    label={hostingReleaseStatusLabel(status)}
                  />
                ) : undefined
              }
              onPress={() => router.push(`/org/${orgId}/hosting/${summary.project.id}`)}
            />
          );
        })}
      </Card>
    </Screen>
  );
}
