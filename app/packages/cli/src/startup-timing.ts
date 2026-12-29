// Optional phase timings for CLI startup.
const setting = process.env.INFRAWRENCH_CLI_TIMING ?? "";
const enabled = setting !== "" && setting !== "0";

interface Mark {
  readonly name: string;
  readonly at: number;
}

const marks: Mark[] = [];
const seen = new Set<string>();

/** Whether `INFRAWRENCH_CLI_TIMING` asked for a report. */
export function timingEnabled(): boolean {
  return enabled;
}

/** Record that `name` finished now. A name already recorded is ignored. */
export function markPhase(name: string): void {
  if (!enabled || seen.has(name)) return;
  seen.add(name);
  marks.push({ name, at: performance.now() });
}

/** The report, one phase per line; empty when timing is off. */
export function formatTimingReport(): string {
  if (!enabled) return "";
  const lines = ["infrawrench startup timing (ms since node start)"];
  const launch = Number(setting);
  if (Number.isFinite(launch) && launch > 1e12) {
    lines.push(`  ${"launch → node".padEnd(28)} ${(performance.timeOrigin - launch).toFixed(1)}`);
  }
  let previous = 0;
  for (const { name, at } of marks) {
    lines.push(`  ${name.padEnd(28)} ${at.toFixed(1).padStart(8)}  +${(at - previous).toFixed(1)}`);
    previous = at;
  }
  return lines.join("\n");
}

/** Write the report to stderr when timing is on. */
export function reportTiming(): void {
  if (!enabled) return;
  try {
    process.stderr.write(`${formatTimingReport()}\n`);
  } catch {
    // stderr is gone (the terminal closed): nothing to report to.
  }
}
