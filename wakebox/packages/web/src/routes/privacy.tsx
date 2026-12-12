import { createFileRoute } from "@tanstack/react-router";
import { openConsentPrompt } from "@infrawrench/analytics";

function PrivacyPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-base font-semibold text-on-surface">Wakebox Privacy & Telemetry</h1>
      <p className="text-xs leading-relaxed text-on-surface-secondary">
        Wakebox uses PostHog (hosted via{" "}
        <code className="font-mono">hedgehogs.infrawrench.com</code>) and Revnu revenue attribution
        strictly on <code className="font-mono">wakebox.io</code> pages, with sensitive masking
        enabled on authenticated dashboard routes and URL redaction stripping query strings and
        secret/session segments.
      </p>
      <p className="text-xs leading-relaxed text-on-surface-secondary">
        End-user White-Label Git Connect pages (<code className="font-mono">connect.*</code> and{" "}
        <code className="font-mono">/s/*</code>) never load Wakebox analytics or Revnu scripts.
      </p>
      <button
        type="button"
        onClick={openConsentPrompt}
        className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-sunken"
      >
        Manage cookie preferences
      </button>
    </div>
  );
}

export const Route = createFileRoute("/privacy")({
  component: PrivacyPage,
});
