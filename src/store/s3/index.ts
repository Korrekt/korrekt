/**
 * The S3 client for Korrekt's own bucket (0024): the signer, the error and the store.
 */

export { S3Error } from "./errors";
export { S3ObjectStore } from "./object-store";
export type { S3Options } from "./options";
export { signS3Request, type SignInput } from "./signing";
