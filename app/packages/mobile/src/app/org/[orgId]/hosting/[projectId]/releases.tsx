import { useLocalSearchParams } from "expo-router";
import { ReleasesScreen } from "@/features/hosting/ReleasesScreen";

/** An environment's releases; `?environment=<id>` (production when absent). */
export default function HostingReleasesRoute() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>();
  return <ReleasesScreen projectId={projectId} />;
}
