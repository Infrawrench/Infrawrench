import { useSyncExternalStore } from "react";
import { Link } from "@tanstack/react-router";
import {
  acceptAnalytics,
  consentPromptVisible,
  declineAnalytics,
  subscribeConsentPrompt,
} from "@infrawrench/analytics";

/**
 * Analytics & cookie consent banner matching Ombud's `AnalyticsConsent.tsx`.
 * Never rendered on white-label Git Connect pages (`/s/*`).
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
        May we use cookies and similar technologies to understand how Waitbox is used and to measure
        our marketing? This turns on product analytics with on-screen text and inputs masked on
        dashboard routes, and purchase attribution.{" "}
        <Link to="/privacy" className="text-on-surface underline hover:text-accent">
          Privacy policy
        </Link>
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={declineAnalytics}
          className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-sunken"
        >
          Decline
        </button>
        <button
          type="button"
          onClick={acceptAnalytics}
          className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-sunken"
        >
          Accept
        </button>
      </div>
    </section>
  );
}
