import { useEffect, useEffectEvent, useRef, useState } from "react";
import { msg, useGT, useMessages } from "gt-react";
import { Modal, useDataString } from "@infrawrench/ui";
import { getCloudAuthStatus, getCloudOrgs, startCloudAuth, type CloudOrg } from "../lib/cloud-api";
import { CLOUD_URL } from "../../env";
import { openExternalUrl } from "../lib/app-shell";

const ONBOARDING_STORAGE_KEY = "infrawrench:onboarding-complete";

export function isOnboardingComplete(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markOnboardingComplete(): void {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
  } catch {
    // Storage being unavailable just means the welcome shows again next launch.
  }
}

type Step = "welcome" | "signing-in" | "pick-org";

interface OnboardingProps {
  /** Sign-in finished in the browser; hand the fetched orgs to the sidebar. */
  onSignedIn: (orgs: CloudOrg[]) => void;
  /** The user picked an organization (or null for local-only mode). */
  onSelectOrg: (orgId: string | null) => void;
  /** The flow is finished: mark it complete and unmount. */
  onDone: () => void;
  /**
   * Skip the welcome and open the browser sign-in at once (a call to action
   * the user accepted already made the pitch). Cancelling lands on the welcome.
   */
  startWithSignIn?: boolean;
}

const PERKS: { title: string; description: string; icon: React.ReactNode }[] = [
  {
    title: msg("Take it everywhere"),
    description: msg(
      "Your accounts, dashboards, and workspaces sync to the web app and your phone.",
    ),
    icon: <PerkIcon d="M12 3v10m0 0l-4-4m4 4l4-4M4 17h16v3H4z" />,
  },
  {
    title: msg("Bring your team"),
    description: msg(
      "Create an organization, invite teammates, and share dashboards, resources, and SSH keys with role-based access.",
    ),
    icon: (
      <PerkIcon d="M9 11a3 3 0 100-6 3 3 0 000 6zm-5 8a5 5 0 0110 0M17 9a2.5 2.5 0 100-5m3 15a4.5 4.5 0 00-4-4.4" />
    ),
  },
  {
    title: msg("Automate in the cloud"),
    description: msg(
      "Workflows and agents run server-side and keep going after your laptop sleeps.",
    ),
    icon: <PerkIcon d="M7 17a4 4 0 01-.6-7.95A5.5 5.5 0 0117.2 8.6 3.75 3.75 0 0116.75 17H7z" />,
  },
  {
    title: msg("Budgets and alerts"),
    description: msg(
      "Track spend across every provider and get notified before costs surprise you.",
    ),
    icon: <PerkIcon d="M4 19V5m0 14h16M8 15v-4m4 4V8m4 7v-6" />,
  },
  // Git and CI are the cloud's: local mode has neither.
  {
    title: msg("Host your code"),
    description: msg(
      "Ombud (ombud.io) gives every branch a page, with review agents that read each push.",
    ),
    icon: (
      <PerkIcon d="M6 3v12M18 9a9 9 0 01-9 9M18 9a3 3 0 100-6 3 3 0 000 6zM6 21a3 3 0 100-6 3 3 0 000 6z" />
    ),
  },
  {
    title: msg("Run CI on every push"),
    description: msg(
      "Infrawrench CI runs your pipelines for repositories on Ombud (ombud.io) and GitHub. Part of Pro.",
    ),
    icon: <PerkIcon d="M9 12l2 2 4-4M12 21a9 9 0 100-18 9 9 0 000 18z" />,
  },
];

function PerkIcon({ d }: { d: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-5 text-accent"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/**
 * First-run welcome screen. Pitches what signing in to Infrawrench Cloud adds
 * on top of local mode, runs the browser OAuth flow, and (once signed in)
 * lets the user pick which organization to start in. Skippable at every step:
 * the app is fully usable locally without an account.
 */
export function Onboarding({
  onSignedIn,
  onSelectOrg,
  onDone,
  startWithSignIn = false,
}: OnboardingProps) {
  const gt = useGT();
  const gtData = useDataString();
  const m = useMessages();
  const [step, setStep] = useState<Step>(startWithSignIn ? "signing-in" : "welcome");
  const [orgs, setOrgs] = useState<CloudOrg[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshingOrgs, setRefreshingOrgs] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function stopPolling() {
    if (pollRef.current) clearInterval(pollRef.current);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    pollRef.current = null;
    timeoutRef.current = null;
  }

  useEffect(() => stopPolling, []);

  // Once per mount, even under StrictMode's double effect run.
  const signInStarted = useRef(false);
  useEffect(() => {
    if (!startWithSignIn || signInStarted.current) return;
    signInStarted.current = true;
    handleSignIn();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, []);

  function receiveOrgs(fetched: CloudOrg[]) {
    setOrgs(fetched);
    onSignedIn(fetched);
  }

  const onFoundOrgs = useEffectEvent(receiveOrgs);

  // After setup opens, an empty response can mean the browser is still saving.
  // A focus event can bring the next check forward, never overlap a pending one.
  useEffect(() => {
    if (!refreshingOrgs || step !== "pick-org") return;
    let active = true;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      if (!active || pending) return;
      clearTimeout(timer);
      pending = true;
      let delay = 3000;
      try {
        const fetched = await getCloudOrgs();
        if (!active) return;
        if (fetched.length > 0) {
          active = false;
          setRefreshingOrgs(false);
          onFoundOrgs(fetched);
          return;
        }
      } catch (e) {
        if (!active) return;
        console.error("[onboarding] failed to refresh orgs:", e);
        delay = 10000;
      } finally {
        pending = false;
      }
      timer = setTimeout(check, delay);
    }

    void check();
    window.addEventListener("focus", check);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("focus", check);
    };
  }, [refreshingOrgs, step]);

  function handleSignIn() {
    setError(null);
    setStep("signing-in");
    startCloudAuth()
      .then(() => {
        // Same poll the sidebar sign-in button uses: the main process has no
        // push event for a completed OAuth callback.
        pollRef.current = setInterval(() => {
          getCloudAuthStatus()
            .then((status) => {
              if (!status.authenticated) return;
              stopPolling();
              getCloudOrgs()
                .then((fetched) => {
                  receiveOrgs(fetched);
                  setStep("pick-org");
                })
                .catch((e) => {
                  console.error("[onboarding] failed to load orgs:", e);
                  setError(gt("Signed in, but loading your organizations failed. Try again."));
                  setStep("welcome");
                });
            })
            .catch(console.error);
        }, 2000);
        timeoutRef.current = setTimeout(() => {
          stopPolling();
          setError(gt("Sign-in timed out. Finish signing in in your browser, then try again."));
          setStep("welcome");
        }, 120_000);
      })
      .catch((e) => {
        console.error("[onboarding] failed to start sign-in:", e);
        setError(gt("Couldn't open the sign-in page. Check your connection and try again."));
        setStep("welcome");
      });
  }

  function handleCancelSignIn() {
    stopPolling();
    setStep("welcome");
  }

  function finish(orgId: string | null) {
    onSelectOrg(orgId);
    onDone();
  }

  function handleCreateOrg() {
    openExternalUrl(`${CLOUD_URL}/onboarding`)
      .then(() => setRefreshingOrgs(true))
      .catch(console.error);
  }

  // No `onClose`: the flow ends by picking an org or choosing local-only, so
  // Escape and backdrop clicks must not leave the app in a half-onboarded state.
  return (
    <Modal ariaLabel={gt("Welcome to Infrawrench")} fullScreen>
      <div className="h-full w-full bg-surface flex flex-col select-none">
        {/* Keep the window draggable while the overlay covers the title bar. */}
        <div
          className="h-8 flex-shrink-0"
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
        />
        <div className="flex-1 overflow-y-auto flex items-center justify-center px-6 py-8">
          {step === "welcome" && (
            <div className="w-full max-w-lg">
              <h1 className="text-xl font-semibold text-on-surface">
                {gt("Welcome to Infrawrench")}
              </h1>
              <p className="mt-1.5 text-sm text-on-surface-tertiary">
                {gt(
                  "All your infrastructure in one place. Sign in to Infrawrench Cloud to get the most out of it:",
                )}
              </p>

              <ul className="mt-6 flex flex-col gap-4">
                {PERKS.map((perk) => (
                  <li key={perk.title} className="flex gap-3">
                    <div className="mt-0.5 flex-shrink-0">{perk.icon}</div>
                    <div>
                      <div className="text-sm font-medium text-on-surface-secondary">
                        {m(perk.title)}
                      </div>
                      <div className="text-xs text-on-surface-muted mt-0.5">
                        {m(perk.description)}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>

              {error && (
                <div className="mt-5 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-danger">
                  {error}
                </div>
              )}

              <div className="mt-7 flex flex-col gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={handleSignIn}
                  className="w-full px-4 py-2.5 text-sm font-medium bg-accent hover:bg-accent-hover text-on-accent rounded-lg transition-colors"
                >
                  {gt("Sign in to Infrawrench Cloud")}
                </button>
                <button
                  type="button"
                  onClick={() => finish(null)}
                  className="w-full px-4 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
                >
                  {gt("Continue without an account")}
                </button>
              </div>
              <p className="mt-4 text-[11px] text-on-surface-faint text-center">
                {gt("Infrawrench also works offline. You can sign in any time from the sidebar.")}
              </p>
            </div>
          )}

          {step === "signing-in" && (
            <div className="w-full max-w-sm text-center">
              <div
                className="mx-auto size-8 rounded-full border-2 border-border-strong border-t-accent animate-spin"
                aria-hidden="true"
              />
              <h1 className="mt-5 text-base font-semibold text-on-surface">
                {gt("Waiting for your browser…")}
              </h1>
              <p className="mt-1.5 text-xs text-on-surface-muted">
                {gt(
                  "Finish signing in in the browser window we just opened. This screen updates automatically.",
                )}
              </p>
              <button
                type="button"
                onClick={handleCancelSignIn}
                className="mt-6 px-4 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
              >
                {gt("Cancel")}
              </button>
            </div>
          )}

          {step === "pick-org" && (
            <div className="w-full max-w-md">
              <h1 className="text-xl font-semibold text-on-surface">
                {orgs.length > 0 ? gt("Choose an organization") : gt("You're signed in")}
              </h1>
              <p className="mt-1.5 text-sm text-on-surface-tertiary">
                {orgs.length > 0
                  ? gt("Pick where you want to start. You can switch any time from the sidebar.")
                  : gt(
                      "You're not in an organization yet. Create one on the web, then pick it up here.",
                    )}
              </p>

              {orgs.length > 0 ? (
                <ul className="mt-6 flex flex-col gap-2">
                  {orgs.map((org, i) => (
                    <li key={org.id}>
                      <button
                        type="button"
                        autoFocus={i === 0}
                        onClick={() => finish(org.id)}
                        className="w-full flex items-center justify-between px-4 py-3 rounded-lg bg-surface-raised border border-border-strong hover:border-accent hover:bg-surface-overlay transition-colors text-left"
                      >
                        <span className="text-sm font-medium text-on-surface-secondary truncate">
                          {gtData(org.displayName)}
                        </span>
                        <span className="ml-3 flex-shrink-0 text-[11px] text-on-surface-faint uppercase tracking-wide">
                          {org.role}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mt-6 flex flex-col gap-2">
                  <button
                    type="button"
                    autoFocus
                    onClick={handleCreateOrg}
                    className="w-full px-4 py-2.5 text-sm font-medium bg-accent hover:bg-accent-hover text-on-accent rounded-lg transition-colors"
                  >
                    {gt("Create an organization")}
                  </button>
                  {refreshingOrgs ? (
                    <div className="flex items-center justify-center gap-2">
                      <span role="status" className="text-sm text-on-surface-tertiary">
                        {gt("Checking…")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setRefreshingOrgs(false)}
                        className="px-3 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay"
                      >
                        {gt("Cancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setRefreshingOrgs(true)}
                      className="w-full px-4 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
                    >
                      {gt("I created one, check again")}
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => finish(null)}
                className="mt-4 w-full px-4 py-2 rounded-lg text-xs text-on-surface-muted hover:text-on-surface-secondary hover:bg-surface-overlay transition-colors"
              >
                {gt("Use locally for now")}
              </button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
