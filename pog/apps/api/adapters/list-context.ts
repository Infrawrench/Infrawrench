import { AsyncLocalStorage } from "node:async_hooks";

// A provider can report partial results several awaits deep. Preserve that
// information only for the listing that made the call, including nested reads.
export function listContext<T>() {
  const local = new AsyncLocalStorage<{ missing: T[]; errors: T[] }>();
  return {
    async run<R>(missing: T[], errors: T[], read: () => R | Promise<R>): Promise<R> {
      return local.run({ missing, errors }, read);
    },
    unread(part: T) {
      const reports = local.getStore();
      if (!reports) return false;
      reports.missing.push(part);
      return true;
    },
    incomplete(info: T) {
      local.getStore()?.errors.push(info);
    },
  };
}
