import { useState } from "react";
import { useGT } from "gt-react";
import type { HostingService } from "@infrawrench/client-core";
import { DeploymentsTab } from "./DeploymentsTab.js";
import { Drawer } from "./Drawer.js";
import { LogsTab } from "./LogsTab.js";
import { MetricsTab } from "./MetricsTab.js";
import { ServiceSettingsTab } from "./ServiceSettingsTab.js";
import { VariablesTab } from "./VariablesTab.js";
import { useProjectScope } from "./context.js";
import { latestReleaseOf, releaseTargetOf } from "./graph.js";
import { Glyph, serviceGlyph } from "./icons.js";
import { StatusDot, toneOfTarget, useHostingLabels } from "./parts.js";

export type ServiceDrawerTab = "deployments" | "variables" | "metrics" | "logs" | "settings";

export function ServiceDrawer({
  service,
  onClose,
}: {
  service: HostingService;
  onClose: () => void;
}) {
  const gt = useGT();
  const labels = useHostingLabels();
  const { detail, environment } = useProjectScope();
  const [tab, setTab] = useState<ServiceDrawerTab>("deployments");
  const release = environment ? latestReleaseOf(detail, environment.id) : null;
  const target = releaseTargetOf(release, service);

  return (
    <Drawer<ServiceDrawerTab>
      title={service.name}
      icon={<Glyph name={serviceGlyph(target?.runtime ?? null, service.shape)} size={16} />}
      subtitle={
        <span className="inline-flex items-center gap-1.5">
          {target ? (
            <>
              <StatusDot tone={toneOfTarget(target.status)} />
              {labels.targetStatus[target.status]}
              {" · "}
            </>
          ) : null}
          {labels.shape[service.shape]}
        </span>
      }
      tabs={[
        { id: "deployments", label: gt("Deployments") },
        { id: "variables", label: gt("Variables") },
        { id: "metrics", label: gt("Metrics") },
        { id: "logs", label: gt("Logs") },
        { id: "settings", label: gt("Settings") },
      ]}
      tab={tab}
      onTab={setTab}
      onClose={onClose}
    >
      {tab === "deployments" ? <DeploymentsTab service={service} /> : null}
      {tab === "variables" ? <VariablesTab service={service} /> : null}
      {tab === "metrics" ? <MetricsTab service={service} /> : null}
      {tab === "logs" ? <LogsTab service={service} /> : null}
      {tab === "settings" ? <ServiceSettingsTab service={service} onDeleted={onClose} /> : null}
    </Drawer>
  );
}
