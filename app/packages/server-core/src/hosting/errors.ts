/**
 * The one error hosting code throws for something a caller can act on. The
 * API handlers map `kind` to a status; anything else is a 500.
 */
export class HostingError extends Error {
  constructor(
    readonly kind: "bad-request" | "forbidden" | "not-found" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "HostingError";
  }
}
