/** Parameters passed to `getLogs`. */
export interface LogsFetchParams {
  /** Max lines to return from the tail. */
  tailLines?: number;
  /** Container name to fetch: required when the resource has more than one. */
  container?: string;
  /** If true, fetch logs from the previous container instance (pre-restart). */
  previous?: boolean;
}

/** Return shape of `getLogs`. */
export interface LogsFetchResult {
  /** Raw log text. Each line is a log entry including its trailing newline. */
  text: string;
  /** Container names available for this resource (drives the UI dropdown). */
  containers: string[];
  /** The container the returned `text` came from. */
  activeContainer: string;
}
