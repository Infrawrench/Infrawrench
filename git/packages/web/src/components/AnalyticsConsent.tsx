import { useSyncExternalStore } from "react";
import {
  acceptAnalytics,
  consentPromptVisible,
  declineAnalytics,
  subscribeConsentPrompt,
} from "@infrawrench/analytics";
import { buttonClass } from "./Button";

/**
 * The analytics consent prompt, shown only to visitors in the EEA, UK and
 * Switzerland who have not answered yet (or who reopened it from Cookie
 * preferences). Accept and Decline are deliberately the same weight.
 */
export function AnalyticsConsent() {
  const visible = useSyncExternalStore(subscribeConsentPrompt, consentPromptVisible, () => false);
  if (!visible) return null;

  return (
    <section
      aria-label="Cookie preferences"
      className="fixed bottom-4 left-4 right-4 z-50 rounded-lg border border-border bg-surface-raised p-4 shadow-lg sm:right-auto sm:max-w-sm"
    >
      <p className="text-xs leading-relaxed text-on-surface-secondary">
        May we use cookies and similar technologies to understand how Ombud is used and to measure
        our marketing? This turns on product analytics, session replays with on-screen text and
        inputs masked, and purchase measurement that can be shared with advertising platforms.{" "}
        <a
          href="https://infrawrench.com/privacy#telemetry"
          target="_blank"
          rel="noopener noreferrer"
          className="text-on-surface underline hover:text-accent"
        >
          Privacy policy
        </a>
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={declineAnalytics} className={buttonClass("secondary", "sm")}>
          Decline
        </button>
        <button type="button" onClick={acceptAnalytics} className={buttonClass("secondary", "sm")}>
          Accept
        </button>
      </div>
    </section>
  );
}
