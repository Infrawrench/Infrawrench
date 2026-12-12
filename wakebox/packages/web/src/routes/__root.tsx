import { useEffect } from "react";
import { createRootRoute, Outlet, useLocation } from "@tanstack/react-router";
import { AnalyticsConsent } from "../components/AnalyticsConsent";
import { AppShell } from "../components/AppShell";
import { isWhiteLabelOrAuthPath, startWakeboxAnalytics } from "../lib/analytics";

function Root() {
  const pathname = useLocation({ select: (l) => l.pathname });
  const isWhiteLabel = isWhiteLabelOrAuthPath(pathname);

  useEffect(() => {
    // Lazy analytics after first render; strictly skipped on White-Label Connect pages (`/s/*`).
    startWakeboxAnalytics(pathname);
  }, [pathname]);

  const fullBleed = pathname === "/" || pathname === "/docs" || isWhiteLabel;

  return (
    <>
      {fullBleed ? (
        <Outlet />
      ) : (
        <AppShell>
          <Outlet />
        </AppShell>
      )}
      {!isWhiteLabel ? <AnalyticsConsent /> : null}
    </>
  );
}

export const Route = createRootRoute({ component: Root });
