/** A caller's mistake in the quantum readiness API, with the status it answers as. */
export class CryptoInputError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = "CryptoInputError";
  }
}
