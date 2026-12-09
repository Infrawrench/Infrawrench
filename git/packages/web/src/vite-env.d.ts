/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** In-browser mock API (`dev:mock`); omitted in production builds. */
  readonly VITE_GIT_MOCK?: string;
  /** Artificial latency per mock API call in ms. */
  readonly VITE_GIT_MOCK_DELAY?: string;
  /** PostHog project API key (phc_...). Unset turns analytics off entirely. */
  readonly VITE_POSTHOG_KEY?: string;
  /** PostHog ingestion host; defaults to the hedgehogs.infrawrench.com reverse proxy. */
  readonly VITE_POSTHOG_HOST?: string;
}
