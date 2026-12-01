// The runners behind the proxy. A run is placed on the runner where it
// is expected to finish soonest: the cores it can have there, as many as
// the run keeps busy at once, each counted by how fast it is, plus what
// other runners would add by helping where the link between them is fast
// enough (`placementOrder`, and the README's "Placement"); a runner that
// answers 429,
// or that is draining before an update or a stop, is passed over, and the
// caller only hears 429 when every runner is full, draining or down. Run
// ids carry the runner's name (`<name>.<id>`), so status and log requests
// go straight back to it.
//
// A run can need a platform other than `wasm` (`linux`, jobs that run in
// a VM), which not every runner has: the caller names them in
// `platforms`, and `place` then tries only the runners whose capacity lists
// every one, in the same order. When no runner that is up has them all, it
// places the run as usual: its other jobs still run, and the runner fails
// the jobs it has no machines for, saying so.
//
// A run can be shared: a runner that says `split` in its capacity takes a
// run request with `split`, and the other such runners are then offered
// the same request as helpers (`app.ts`, and the README's "Split runs").
//
// The list comes from the `runners` table (`PUT /v1/runners`, which the
// Terraform in `infra/terraform` keeps in step with the hosts it
// provisions), or from the `RUNNERS` variable when the table is empty:
// `name=url` entries, or plain URLs named by their position.

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface RunnerEntry {
  name: string;
  url: string;
}

export interface Capacity {
  name: string;
  url: string;
  up: boolean;
  draining: boolean;
  version: string | null;
  slotsTotal: number;
  slotsFree: number;
  runsActive: number;
  /** The cores the runner gives its jobs; `null` when it does not say. */
  cpus: number | null;
  /** The runner's job memory budget, in bytes; `null` when it has none. */
  memoryTotal: number | null;
  /** What running jobs have reserved of it. */
  memoryUsed: number | null;
  /**
   * What jobs ready to start but not started yet ask for. `null` from a
   * runner older than the field, which then counts as nothing waiting.
   */
  memoryWaiting: number | null;
  /** Isolates V8 abandoned after running out of memory since the runner started. */
  v8LostIsolates: number | null;
  /**
   * The most their heaps hold, in bytes, out of the memory the runner keeps
   * for itself; it restarts before that is used up. `null` when not reported.
   */
  v8LostHeap: number | null;
  /** Whether it takes `split` in a run request, to share a run or help one. */
  split: boolean;
  /** The runs of other runners it is helping now. */
  runsHelping: number;
  /**
   * Whether it takes `notify` in a run request, to tell the caller as the
   * run changes. A runner older than the field refuses a request with it.
   */
  notify: boolean;
  /**
   * The platforms it runs jobs on: always `wasm`, and `linux` when it has
   * the machines for it. `["wasm"]` from a runner older than
   * the field; empty for a runner that did not answer.
   */
  platforms: string[];
  /**
   * How fast one of its cores is, measured by the runner at start; only a
   * ratio between runners means anything. `null` from a runner older than
   * the field.
   */
  coreSpeed: number | null;
  /**
   * The cores its jobs can keep busy at full speed: its physical cores
   * and a quarter for each further hardware thread, at most `cpus`.
   * `null` from a runner older than the field.
   */
  cores: number | null;
  /** Its physical cores (hardware threads of one core counted once). */
  coresPhysical: number | null;
  /** How many of its CPUs are busy now, averaged over a few seconds. */
  cpuBusy: number | null;
  /**
   * How fast it reads from the store, in megabits a second (objects of
   * 16 MiB or more, round trip included); `null` until it has read one.
   */
  storeMbps: number | null;
}

/** A run placed on a runner, and the runners it was not placed on. */
export interface Placed {
  runner: string;
  response: Response;
  /** The runner it landed on, as it answered `/v1/capacity`. */
  capacity: Capacity;
  /** The other runners that were up and not draining, best placed first. */
  others: Capacity[];
  /**
   * The others worth offering the run to as helpers (`sharesWith`): ones
   * that share runs, with a link to the store fast enough that moving a
   * job pays. Empty when the run stays on its runner.
   */
  helpers: Capacity[];
}

/**
 * The job memory a runner could give a new run: its budget, less what
 * running jobs hold and queued jobs ask for. Below zero when its admitted
 * work already wants more than it has; `null` when it reports no budget.
 */
export function memoryRoom(c: Capacity): number | null {
  if (c.memoryTotal === null || c.memoryUsed === null) return null;
  return c.memoryTotal - c.memoryUsed - (c.memoryWaiting ?? 0);
}

/**
 * What a new run could expect of a runner's job memory, in bytes, or
 * `null` when it reports no budget:
 *
 *     (budget + room) / 2 / (runs_active + 1)
 *
 * That is the budget shared among the runs it would then have, an average
 * of its whole budget (what runs get over their life, as the
 * jobs that hold memory now finish) and its room now (budget less held and
 * queued, floored at minus the budget). A run lasts tens of minutes and a
 * runner's reservations swing from a quarter to all of its budget in ten,
 * so the number of runs it shares the host with counts as much as what is
 * free at the moment it is placed. Job memory is all a runner's Node
 * jobs are held to: each V8 heap counts against its own job's memory, and
 * nothing is shared between the heaps of different jobs (#1158), so
 * placement has no V8 term.
 */
export function placementShare(c: Capacity): number | null {
  const room = memoryRoom(c);
  if (room === null || c.memoryTotal === null) return null;
  const memory = (c.memoryTotal + Math.max(room, -c.memoryTotal)) / 2;
  return memory / (c.runsActive + 1);
}

/**
 * The job memory that keeps one core busy, in bytes. A test job reserves
 * 4 to 6 GiB and keeps 2.3 threads busy at two Vitest workers; four such
 * jobs filled ci-2's 25.7 GiB with 9 of its 16 vCPUs busy. One core for
 * each 2 GiB sits between those, so a runner with less than 2 GiB a core
 * (ci-2) counts as short of memory before it is short of cores, and one
 * with more (ci-1, 3 GiB a core) the other way round.
 */
export const MEMORY_PER_CORE = 2 * 1024 ** 3;

/**
 * The CPU work of a typical pull request's run, in core-seconds: 2,000 to
 * 2,400 measured, one plugin changed against a warm task cache. A cold run
 * (nothing cached) is about 4,900.
 */
export const TYPICAL_RUN_WORK = 2400;

/**
 * The cores a new run could expect of a runner's CPUs, or `null` when it
 * does not report them. The same shape as `placementShare`:
 *
 *     (cpus + idle) / 2 / (runs_active + 1)
 *
 * where `idle` is the cores no job runs on now: `cpus` less the jobs
 * running (the slots in use), floored at none. A job is at least one
 * busy thread, so this never counts a busy core as idle; it can count an
 * idle one as busy only on a runner with more jobs than cores, which has
 * none to spare anyway. Like memory, what is idle at the moment of placing
 * is half the answer: a run admitted a second ago has started nothing yet,
 * and the cores it will take are only visible in `runs_active`.
 */
export function coreShare(c: Capacity): number | null {
  // The cores a runner can keep busy at full speed, and how many of them
  // are busy now, where it says; otherwise its vCPUs, and the slots in use.
  const total = c.cores !== null && c.cores > 0 ? c.cores : c.cpus;
  if (total === null || total <= 0) return null;
  const busy = c.cpuBusy ?? (c.cpus !== null ? c.slotsTotal - c.slotsFree : 0);
  const idle = Math.max(0, total - busy);
  return (total + idle) / 2 / (c.runsActive + 1);
}

/**
 * The cores a new run could expect to keep busy on a runner: its share of
 * the CPUs (`coreShare`), held to what its share of the job memory
 * (`placementShare`) lets it run at once, at `MEMORY_PER_CORE`. A runner
 * that does not report its CPUs is ranked by memory alone, as every runner
 * was before; `null` when it reports no memory budget either.
 */
export function runCores(c: Capacity): number | null {
  const cores = coreShare(c);
  const memory = placementShare(c);
  if (memory === null) return null;
  const byMemory = memory / MEMORY_PER_CORE;
  return cores === null ? byMemory : Math.min(cores, byMemory);
}

/**
 * How long a run of `work` core-seconds is expected to take on a runner,
 * in seconds: the work over `runCores`. `null` when the runner reports no
 * budget, `Infinity` when its admitted work already wants more than all of
 * it. Every runner's estimate is the same `work` over its cores, so the
 * order of runners does not depend on how large the run is, which the
 * proxy cannot see.
 */
export function expectedSeconds(c: Capacity, work: number = TYPICAL_RUN_WORK): number | null {
  const cores = runCores(c);
  if (cores === null) return null;
  return cores <= 0 ? Infinity : work / cores;
}

/**
 * Orders runners for a new run, best first:
 *
 * 1. Runners that report a job memory budget, then those that do not.
 * 2. The most `runCores`, which is the shortest `expectedSeconds`: the
 *    cores a run can expect, the new one included, held to what its share
 *    of the job memory lets it use.
 * 3. The most room (budget less held and queued), so a full pool places a
 *    run where the smallest backlog waits.
 * 4. Then the most free slots, the fewest active runs, and the name, so the
 *    order is stable.
 *
 * Memory alone sent a run to whichever runner had the most of it for each
 * run, and the two runners have nearly the same: 24 GiB on 8 cores and
 * 25.7 GiB on 16. A run's time is its CPU work over the cores it gets, so
 * the same run takes twice as long on the first. Slots alone would send
 * every run to the runner with the most of them while its memory is full
 * (#1089). Free memory alone, ranked ahead of run counts, sent every run
 * to a runner with 2 GiB free and four runs over one with none free and
 * two (#1132): a run's jobs wait for memory, and a run cannot move once it
 * starts. Dividing by the runs a runner would then have is what spreads a
 * burst: each run placed makes that runner worth less to the next.
 */
export function byPlacement(a: Capacity, b: Capacity): number {
  const coresA = runCores(a);
  const coresB = runCores(b);
  if ((coresA === null) !== (coresB === null)) return coresA === null ? 1 : -1;
  if (coresA !== null && coresB !== null) {
    const order = coresB - coresA || (memoryRoom(b) ?? 0) - (memoryRoom(a) ?? 0);
    if (order !== 0) return order;
  }
  return (
    b.slotsFree - a.slotsFree ||
    a.runsActive - b.runsActive ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );
}

/**
 * The cores a run keeps busy at once when the request does not say
 * (`cores`, from the runner's `/v1/concurrency`): about what a pull
 * request's run of a monorepo does.
 */
export const TYPICAL_RUN_CORES = 8;

/**
 * Below this many megabits a second between a runner and the store,
 * moving a job to another runner costs more than its cores win back. A
 * job's caches come from the store wherever it runs; what moving it adds
 * is the artifacts it needs (at most 64 MiB) and the run's scratch files,
 * so only a slow link makes that a large share of a job's time. A run
 * then stays on one runner. Above `LINK_FULL_MBPS` sharing costs nothing
 * worth counting, and in between it is counted in proportion. (Measured
 * 2026-12-01: ci-1 reads the store at 77 to 263 Mbit/s, ci-2 at 285; a
 * floor of 100 had runs shared or not by which side of it ci-1 happened
 * to be on.)
 */
export const LINK_FLOOR_MBPS = 25;
export const LINK_FULL_MBPS = 200;

/**
 * What a helper's core is worth to a shared run, link aside, against one
 * of the run's own runner: a helper joins seconds into the run, builds
 * the workspace a second time, and what its jobs need and leave crosses
 * the store. Measured on cicdbench (2026-12-01): split from ci-1, fastapi
 * (21 cores) beat ci-2 alone, while tRPC (36) and ripgrep (57) took 288 s
 * and 283 s against 234 s and 201 s on ci-2 alone. 0.6 places the first
 * on ci-1 and the others on ci-2; 0.9 had placed all three on ci-1.
 */
export const SHARE_EFFICIENCY = 0.6;

/**
 * How much of a helper's work counts for a run shared between `a` and
 * `b`: 0 when the slower of their links to the store is under
 * `LINK_FLOOR_MBPS`, 1 above `LINK_FULL_MBPS`. A runner that has not
 * measured its link yet counts as fast: nothing says otherwise.
 */
export function linkFactor(a: Capacity, b: Capacity): number {
  const mbps = Math.min(a.storeMbps ?? LINK_FULL_MBPS, b.storeMbps ?? LINK_FULL_MBPS);
  return Math.min(1, Math.max(0, (mbps - LINK_FLOOR_MBPS) / (LINK_FULL_MBPS - LINK_FLOOR_MBPS)));
}

/**
 * Each runner's core speed over the fastest's (1 for the fastest), by
 * name. Every runner counts 1 when any of them does not say: a ratio to
 * a runner that cannot be compared would favour whichever says less.
 */
export function relativeSpeeds(runners: readonly Capacity[]): Map<string, number> {
  const speeds = runners.map((r) => r.coreSpeed);
  const known = speeds.every((s): s is number => s !== null && s > 0);
  const fastest = known ? Math.max(...(speeds as number[])) : 1;
  return new Map(runners.map((r) => [r.name, known ? (r.coreSpeed as number) / fastest : 1]));
}

/**
 * The cores a runner has idle now for another runner's run: its cores
 * less those busy, as a helper takes only what its own runs leave.
 */
export function spareCores(c: Capacity): number {
  const total = c.cores !== null && c.cores > 0 ? c.cores : (c.cpus ?? 0);
  const busy = c.cpuBusy ?? (c.cpus !== null ? c.slotsTotal - c.slotsFree : 0);
  return Math.max(0, total - busy);
}

/** Whether `helper` may be offered a run that `runner` has. */
export function sharesWith(runner: Capacity, helper: Capacity): boolean {
  return runner.split && helper.split && helper !== runner && linkFactor(runner, helper) > 0;
}

/**
 * How fast a run that keeps `demand` cores busy goes on `runner`, in cores
 * of the fastest runner's speed: the cores it can have there
 * (`runCores`), up to `demand`, times their speed; then, while the run
 * wants more, what each other runner it may be shared with has idle,
 * fastest first, times its speed, the link between them (`linkFactor`)
 * and what sharing costs (`SHARE_EFFICIENCY`). `null` when the runner reports no memory budget.
 *
 * A run's time is its work over this, so the order of runners is the
 * order of when it would finish. A run that fits a fast runner goes there
 * even when a larger one is idle: one slow core is a slow `tsc` or linker
 * whatever the others do. A run wider than the fast runner goes there
 * too when its helpers make up the rest, and to the largest runner when
 * they cannot, which is what a slow link to the store comes to.
 */
export function runThroughput(
  runner: Capacity,
  others: readonly Capacity[],
  demand: number,
  speeds: Map<string, number>,
): number | null {
  const cores = runCores(runner);
  if (cores === null) return null;
  const own = Math.min(Math.max(cores, 0), demand);
  let throughput = own * (speeds.get(runner.name) ?? 1);
  let wanted = demand - own;
  const helpers = others
    .filter((h) => sharesWith(runner, h))
    .sort((a, b) => (speeds.get(b.name) ?? 1) - (speeds.get(a.name) ?? 1));
  for (const helper of helpers) {
    if (wanted <= 0) break;
    const lent = Math.min(spareCores(helper), wanted);
    throughput +=
      lent * (speeds.get(helper.name) ?? 1) * linkFactor(runner, helper) * SHARE_EFFICIENCY;
    wanted -= lent;
  }
  return throughput;
}

/**
 * Whether a run of `demand` cores is narrow enough to want fast cores:
 * it fits the physical cores of the runner with the fastest ones. A wider
 * run is paced by how many cores it gets, not how fast one is, and goes
 * where it gets the most (on cicdbench, runs of 30 to 57 cores took 20 to
 * 110% longer on a 16-core 5.75 GHz host, alone or split from it, than on
 * a 96-core 4.5 GHz one, while runs of 6 to 15 cores took 5 to 30% less).
 * `true` when no runner reports a speed.
 */
export function wantsFastCores(runners: readonly Capacity[], demand: number): boolean {
  const speeds = relativeSpeeds(runners);
  // Every runner the same speed (or not saying): nothing to prefer.
  if (runners.every((r) => speeds.get(r.name) === 1)) return true;
  const fastest = runners.find((r) => speeds.get(r.name) === 1);
  const cores = fastest?.coresPhysical ?? fastest?.cores ?? null;
  return cores === null || demand <= cores;
}

/**
 * Orders runners for a new run that keeps `demand` cores busy, best
 * first: the highest `runThroughput`, then `byPlacement` among runners it
 * cannot tell apart (within 2%) and for runners that report no memory
 * budget, which come last. A run too wide for the fastest runner's cores
 * (`wantsFastCores`) is ranked with every runner at the same speed, so it
 * goes to the runner where it gets the most cores, and to the fast one
 * only when that one has more room: the fast runner is kept for narrow
 * runs unless the others are short of capacity.
 */
export function placementOrder(
  runners: readonly Capacity[],
  demand: number = TYPICAL_RUN_CORES,
): Capacity[] {
  const speeds = wantsFastCores(runners, demand)
    ? relativeSpeeds(runners)
    : new Map(runners.map((r) => [r.name, 1]));
  const score = new Map(
    runners.map((r) => [
      r.name,
      runThroughput(
        r,
        runners.filter((o) => o !== r),
        demand,
        speeds,
      ),
    ]),
  );
  return [...runners].sort((a, b) => {
    const sa = score.get(a.name) ?? null;
    const sb = score.get(b.name) ?? null;
    if ((sa === null) !== (sb === null)) return sa === null ? 1 : -1;
    if (sa !== null && sb !== null && Math.abs(sa - sb) > 0.02 * Math.max(sa, sb)) return sb - sa;
    return byPlacement(a, b);
  });
}

/** A non-negative count (bytes, isolates) from a capacity body, or `null`. */
function bytes(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A positive number from a capacity body, or `null`. */
function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** The platforms a capacity body lists: its strings, or `["wasm"]` when it lists none. */
function platformsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return ["wasm"];
  return [...new Set(value.filter((p): p is string => typeof p === "string"))];
}

/** Whether a runner has every platform in `needs`. */
export function hasPlatforms(c: Capacity, needs: readonly string[]): boolean {
  return needs.every((p) => c.platforms.includes(p));
}

/** How long a runner gets to answer a capacity probe before it counts as down. */
const PROBE_TIMEOUT_MS = 2000;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isRunnerName(name: string): boolean {
  return NAME.test(name);
}

/** A runner base URL: http or https, no path beyond `/`, no credentials. */
export function isRunnerUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      u.username === "" &&
      u.password === "" &&
      (u.pathname === "/" || u.pathname === "") &&
      u.search === ""
    );
  } catch {
    return false;
  }
}

/** Parses the `RUNNERS` variable. */
export function parseRunnerList(list: string): RunnerEntry[] {
  return list
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry, index) => {
      const eq = entry.indexOf("=");
      const [name, url] =
        eq > 0 ? [entry.slice(0, eq), entry.slice(eq + 1)] : [String(index), entry];
      return { name, url: url.replace(/\/+$/, "") };
    });
}

export class Pool {
  constructor(
    readonly runners: RunnerEntry[],
    private readonly key: string,
    private readonly fetchFn: Fetch,
  ) {}

  static fromList(list: string, key: string, fetchFn: Fetch): Pool {
    return new Pool(parseRunnerList(list), key, fetchFn);
  }

  find(name: string): RunnerEntry | undefined {
    return this.runners.find((r) => r.name === name);
  }

  /** A request to runner `name`, with the runners' key. */
  call(name: string, path: string, init: RequestInit = {}): Promise<Response> {
    const runner = this.find(name);
    if (!runner) return Promise.reject(new Error(`no runner named ${name}`));
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.key}`);
    if (init.body !== undefined && !headers.has("Content-Type"))
      headers.set("Content-Type", "application/json");
    return this.fetchFn(`${runner.url}${path}`, { ...init, headers });
  }

  async capacity(): Promise<Capacity[]> {
    return Promise.all(
      this.runners.map(async ({ name, url }): Promise<Capacity> => {
        const down: Capacity = {
          name,
          url,
          up: false,
          draining: false,
          version: null,
          slotsTotal: 0,
          slotsFree: 0,
          runsActive: 0,
          cpus: null,
          memoryTotal: null,
          memoryUsed: null,
          memoryWaiting: null,
          v8LostIsolates: null,
          v8LostHeap: null,
          split: false,
          runsHelping: 0,
          notify: false,
          platforms: [],
          coreSpeed: null,
          cores: null,
          coresPhysical: null,
          cpuBusy: null,
          storeMbps: null,
        };
        try {
          const res = await this.call(name, "/v1/capacity", {
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          });
          if (!res.ok) return down;
          const body = (await res.json()) as {
            slots_total?: number;
            slots_free?: number;
            runs_active?: number;
            cpus?: unknown;
            memory_total?: unknown;
            memory_used?: unknown;
            memory_waiting?: unknown;
            v8_lost_isolates?: unknown;
            v8_lost_heap?: unknown;
            draining?: boolean;
            version?: string;
            split?: unknown;
            runs_helping?: unknown;
            notify?: unknown;
            platforms?: unknown;
            core_speed?: unknown;
            cores?: unknown;
            cores_physical?: unknown;
            cpu_busy?: unknown;
            store_mbps?: unknown;
          };
          return {
            name,
            url,
            up: true,
            draining: body.draining === true,
            version: typeof body.version === "string" ? body.version : null,
            slotsTotal: body.slots_total ?? 0,
            slotsFree: body.slots_free ?? 0,
            runsActive: body.runs_active ?? 0,
            cpus: bytes(body.cpus),
            memoryTotal: bytes(body.memory_total),
            memoryUsed: bytes(body.memory_used),
            memoryWaiting: bytes(body.memory_waiting),
            v8LostIsolates: bytes(body.v8_lost_isolates),
            v8LostHeap: bytes(body.v8_lost_heap),
            split: body.split === true,
            runsHelping: bytes(body.runs_helping) ?? 0,
            notify: body.notify === true,
            platforms: platformsOf(body.platforms),
            coreSpeed: positive(body.core_speed),
            cores: positive(body.cores),
            coresPhysical: positive(body.cores_physical),
            cpuBusy: bytes(body.cpu_busy),
            storeMbps: positive(body.store_mbps),
          };
        } catch {
          return down;
        }
      }),
    );
  }

  /**
   * Sends a slot-taking request (a run or a prepare) to the runner best
   * placed to start it (`byPlacement`), then the next if that one refuses.
   * Returns the runner it landed on, or `null` when none would. A body
   * given as a function is made for each runner tried, from it and the
   * other runners that could have taken the request.
   *
   * A request that needs `platforms` is tried only on the runners that have
   * all of them, when any that is up does; otherwise on every runner, as
   * one that needs none (see the top of this file). Either way `others` is
   * every other runner that is up and not draining. `demand` is the cores
   * the run keeps busy at once (`placementOrder`).
   */
  async place(
    path: string,
    body: string | ((runner: Capacity, helpers: Capacity[]) => string),
    platforms: readonly string[] = [],
    demand: number = TYPICAL_RUN_CORES,
  ): Promise<Placed | null> {
    const order = placementOrder(
      (await this.capacity()).filter((c) => c.up && !c.draining),
      demand,
    );
    const capable = order.filter((c) => hasPlatforms(c, platforms));
    for (const runner of capable.length > 0 ? capable : order) {
      const others = order.filter((c) => c !== runner);
      const helpers = others.filter((o) => sharesWith(runner, o));
      let response: Response;
      try {
        response = await this.call(runner.name, path, {
          method: "POST",
          body: typeof body === "string" ? body : body(runner, helpers),
        });
      } catch {
        continue;
      }
      if (response.status === 429) {
        await response.body?.cancel();
        continue;
      }
      return { runner: runner.name, response, capacity: runner, others, helpers };
    }
    return null;
  }

  /** The first runner that answers a request that any runner can serve. */
  async any(path: string, init: RequestInit = {}): Promise<Response | null> {
    for (const { name } of this.runners) {
      try {
        const response = await this.call(name, path, init);
        if (response.status < 500) return response;
        await response.body?.cancel();
      } catch {
        // Down; try the next.
      }
    }
    return null;
  }
}

/** Splits a proxy run id (`<runner>.<id>`) whose runner is in the pool. */
export function parseRunId(id: string, pool: Pool): { runner: string; id: string } | null {
  const match = /^([a-z0-9][a-z0-9-]{0,39})\.([0-9a-f]{32})$/.exec(id);
  if (!match) return null;
  const [, runner = "", runId = ""] = match;
  return pool.find(runner) ? { runner, id: runId } : null;
}
