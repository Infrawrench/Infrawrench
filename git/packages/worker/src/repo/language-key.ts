// The persisted languages_commit is an internal cache key. Older versions used
// a bare commit id. Invalidate lazily so reads keep their existing breakdown
// while the normal background job recounts once per repository.
const version = "v2:";
export const languageKey = (commit: string): string => version + commit;
export const hasLanguageMeasurement = (key: string | null): boolean =>
  key?.startsWith(version) === true;
