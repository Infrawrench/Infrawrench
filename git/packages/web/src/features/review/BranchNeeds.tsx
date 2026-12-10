/**
 * Where a branch stands, asked once for the header and the page under it,
 * and asked again every few seconds while an agent or a review is at work.
 */
import { useQuery } from "@tanstack/react-query";
import type { BranchPageState } from "@infrawrench/git-contract";
import { queries } from "../../api/queries";
import { Icon, Spinner, type IconName } from "../../components/icons";
import { useRepoRef } from "../../layout/RepoLayout";
import { useSession } from "../../lib/session";
import {
  isLive,
  isThreadActive,
  isThreadFailed,
  needsNow,
  withLiveAgent,
  type Tone,
} from "./branch";
import { optional } from "./optional";
import { branchStateQuery } from "./requests";

/** How often the page asks again while an agent or a review is at work. */
export const LIVE_MS = 4000;

/** How often the page checks a connected T3 Code thread's live run status. */
export const AGENT_LIVE_MS = 10_000;

const TONE_CLASS: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  notice: "text-notice",
  neutral: "text-on-surface-muted",
};
const TONE_ICON: Record<Tone, IconName> = {
  success: "checkCircle",
  warning: "eye",
  danger: "alertCircle",
  notice: "bot",
  neutral: "circleDot",
};

export function useBranchState(branchKey: string) {
  const repo = useRepoRef();
  return useQuery({
    ...branchStateQuery(repo, branchKey),
    refetchInterval: (query) => (isLive(query.state.data) ? LIVE_MS : false),
  });
}

/**
 * Live status of a branch's connected T3 Code thread (`agents.get`).
 * Kept separate from `branch-state` so the page's core state stays a fast
 * Postgres read while still detecting failed model invocations on the thread.
 */
export function useLiveAgent(branchKey: string, state: BranchPageState | undefined) {
  const repo = useRepoRef();
  const session = useSession();
  const enabled =
    session.data?.user != null &&
    state !== undefined &&
    state.state !== "merged" &&
    state.state !== "closed" &&
    state.agent?.kind === "t3" &&
    state.agent.externalRefs["threadId"] !== undefined;
  return useQuery({
    ...optional(queries.agents.get({ params: { ...repo, branch: branchKey } })),
    enabled,
    refetchInterval: (query) => {
      if (!enabled) return false;
      const live = query.state.data?.agent ?? null;
      return isLive(state) || isThreadActive(live) || isThreadFailed(live) ? AGENT_LIVE_MS : false;
    },
  });
}

/** The line under a branch's title: what it needs now. */
export function BranchNeeds({ branchKey }: { branchKey: string }) {
  const state = useBranchState(branchKey);
  const liveAgent = useLiveAgent(branchKey, state.data);
  if (state.data === undefined) return null;
  const merged = withLiveAgent(state.data, liveAgent.data?.agent);
  const failed = isThreadFailed(merged.agent);
  const { tone, text } = needsNow(merged);
  return (
    <p role="status" className="mt-3 flex items-center gap-2 text-sm text-on-surface-secondary">
      {merged.state === "agent_working" && !failed ? (
        <Spinner size={15} className={TONE_CLASS[tone]} />
      ) : (
        <Icon name={TONE_ICON[tone]} size={15} className={TONE_CLASS[tone]} />
      )}
      {text}
    </p>
  );
}
