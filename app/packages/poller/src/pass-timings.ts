/** One summary per invocation. A pass still running at timeout needs an earlier breadcrumb. */
export class PassTimings {
  private readonly totals = new Map<
    string,
    { runs: number; totalMs: number; maxMs: number; threw: number }
  >();

  async measure(name: string, run: () => Promise<void>): Promise<void> {
    const started = Date.now();
    const slow = setTimeout(() => {
      console.warn("[poller] still running", { pass: name, elapsedMs: Date.now() - started });
    }, 10_000);
    let threw = true;
    try {
      await run();
      threw = false;
    } finally {
      clearTimeout(slow);
      const elapsed = Date.now() - started;
      const total = this.totals.get(name) ?? { runs: 0, totalMs: 0, maxMs: 0, threw: 0 };
      total.runs++;
      total.totalMs += elapsed;
      total.maxMs = Math.max(total.maxMs, elapsed);
      if (threw) total.threw++;
      this.totals.set(name, total);
    }
  }

  take() {
    const summary = Object.fromEntries(this.totals);
    this.totals.clear();
    return summary;
  }
}
