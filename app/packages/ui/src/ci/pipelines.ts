import type { CiLiveRun, CiJobSummary } from "@infrawrench/client-core";
import { baseKey, type GraphJob } from "./graph.js";

/** One pipeline of a run, as the view draws it. */
export interface PipelineView {
  name: string;
  jobs: GraphJob[];
}

/** A finished run's pipelines, from its jobs' reports. */
export function finishedPipelines(jobs: readonly CiJobSummary[]): PipelineView[] {
  const pipelines: PipelineView[] = [];
  for (const job of jobs) {
    let pipeline = pipelines.find((p) => p.name === job.pipeline);
    if (!pipeline) {
      pipeline = { name: job.pipeline, jobs: [] };
      pipelines.push(pipeline);
    }
    pipeline.jobs.push({
      pipeline: job.pipeline,
      id: job.id,
      name: job.name,
      status: job.status,
      durationMs: job.durationMs,
      cached: job.reason?.startsWith("Cached:") ?? false,
      needs: job.needs ?? [],
    });
  }
  return pipelines;
}

/**
 * A running run's pipelines, from its live log: every job the runner
 * announced, waiting until its events arrive. A key whose matrix was not
 * known yet shows its entries as they start, or itself until then.
 */
export function livePipelines(live: CiLiveRun): PipelineView[] {
  const all = Object.values(live.jobs);
  return live.pipelines.map((pipeline) => {
    const seenById = new Map(
      all.filter((job) => job.pipeline === pipeline.name).map((job) => [job.id, job]),
    );
    const jobs: GraphJob[] = [];
    for (const planned of pipeline.jobs) {
      const ids =
        planned.ids ??
        all
          .filter((j) => j.pipeline === pipeline.name && baseKey(j.id) === planned.key)
          .map((j) => j.id);
      // A key skipped or failed as a whole reports under the key itself.
      const asKey = seenById.get(planned.key);
      for (const id of ids.length > 0 ? ids : [planned.key]) {
        const seen = seenById.get(id) ?? asKey;
        jobs.push({
          pipeline: pipeline.name,
          id,
          name: seen?.name ?? (ids.length === 1 ? planned.name : id),
          status: seen?.status ?? "pending",
          durationMs: seen?.durationMs ?? null,
          startedAt: seen?.startedAt ?? null,
          cached: seen?.cached ?? false,
          needs: planned.needs,
        });
      }
    }
    return { name: pipeline.name, jobs };
  });
}
