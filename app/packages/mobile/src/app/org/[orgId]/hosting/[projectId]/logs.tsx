import { useLocalSearchParams } from "expo-router";
import { HostingLogsScreen } from "@/features/hosting/HostingLogsScreen";

/** An environment's logs; `?environment=<id>` (production when absent). */
export default function HostingLogsRoute() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>();
  return <HostingLogsScreen projectId={projectId} />;
}
