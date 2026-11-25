/** The one error identity raises, carrying the code and status a route answers with. */

export class IdentityError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** Loggable detail; never echoed to the caller. */
    readonly detail?: string,
  ) {
    super(description(code, detail));
    this.name = "IdentityError";
  }
}

function description(code: string, detail?: string): string {
  return detail ? `identity: ${code} (${detail})` : `identity: ${code}`;
}
