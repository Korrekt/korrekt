/**
 * Options and the multipart bounds for Korrekt's own bucket (0024).
 */

export interface S3Options {
  /** Base URL, e.g. `http://objects:7070` or `https://s3.us-east-1.amazonaws.com`. */
  endpoint: string;
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
  /** Key prefix inside the bucket, with no leading slash and an optional trailing one. */
  prefix?: string;
  /** Path-style addressing (`/bucket/key`) is the norm for a self-hosted backend. */
  forcePathStyle?: boolean;
  /** At or above this many bytes, an upload uses multipart with parts of this size. */
  multipartThreshold?: number;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** A multipart part is at least this big, which is the smallest S3 accepts. */
export const MIN_PART_SIZE = 5 * 1024 * 1024;
export const DEFAULT_MULTIPART_THRESHOLD = 64 * 1024 * 1024;
