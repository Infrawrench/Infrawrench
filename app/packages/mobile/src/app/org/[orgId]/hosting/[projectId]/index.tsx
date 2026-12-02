import { useLocalSearchParams } from "expo-router";
import { ProjectScreen } from "@/features/hosting/ProjectScreen";

/** One project; `?environment=<id>` picks the environment (production when absent). */
export default function HostingProjectRoute() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>();
  return <ProjectScreen projectId={projectId} />;
}
