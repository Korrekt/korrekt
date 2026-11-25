/** The error an S3 response maps to, carrying the status a route may answer with. */
export class S3Error extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "S3Error";
    this.status = status;
  }
}
