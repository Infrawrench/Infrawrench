import { useEffect } from "react";
import { Outlet, createRootRoute, useLocation } from "@tanstack/react-router";
import { identifyUser } from "@infrawrench/analytics";
import { useGo } from "../components/AppLink";
import { ErrorState } from "../components/states";
import { SidebarShell } from "../layout/SidebarShell";
import { paths } from "../lib/paths";
import { useDocumentTitle } from "../lib/title";
import { useSession } from "../lib/session";

/** Someone signed in without a username is sent to pick one, and comes back afterwards. */
function useUsernameOnboarding(): void {
  const session = useSession();
  const go = useGo();
  const location = useLocation();
  const needsUsername = session.data?.onboarding?.needsUsername === true;
  const onPage = location.pathname === "/onboarding/username" || location.pathname === "/claim";
  const here = location.href;
  useEffect(() => {
    if (needsUsername && !onPage) go(paths.onboardingUsername(here), { replace: true });
  }, [needsUsername, onPage, here, go]);
}

function Root() {
  useUsernameOnboarding();
  useDocumentTitle();
  const session = useSession();
  const userId = session.data?.user?.id;
  const userEmail = session.data?.user?.email;
  useEffect(() => {
    if (userId) identifyUser(userId, { email: userEmail });
  }, [userId, userEmail]);
  const pathname = useLocation({ select: (location) => location.pathname });
  // Not one sidebar and then the other: nothing is drawn until the reader is known.
  if (session.data === undefined) {
    return (
      <div className="min-h-screen bg-surface">
        {session.error ? (
          <ErrorState error={session.error} onRetry={() => void session.refetch()} />
        ) : null}
      </div>
    );
  }
  // Signed-out visitors on `/` get the full-bleed Ombud landing page rather than an empty sidebar.
  // `/claim` renders its own focused card for both signed-out and newly signed-in users.
  const member = session.data.user !== null && session.data.user.username !== null;
  if ((!member && pathname === "/") || pathname === "/claim") {
    return <Outlet />;
  }
  return (
    <SidebarShell session={session.data}>
      <Outlet />
    </SidebarShell>
  );
}

export const Route = createRootRoute({ component: Root });
