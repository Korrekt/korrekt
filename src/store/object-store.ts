import { config } from "../config";
import { log } from "../lib/logger";
import { DiskObjectStore, type ObjectStore } from "./objects";
import { S3ObjectStore } from "./s3";

/**
 * The object store this process uses (0024).
 *
 * A bucket is used when the four settings that make one reachable are present. Otherwise
 * the data volume is used, which is the single-node shape and what every deployment had
 * before the bucket existed; it is named in the log so an operator never has to guess
 * which one is in force.
 */
export function configuredObjectStore(): ObjectStore {
  const s3 = config.s3;
  if (s3.endpoint && s3.bucket && s3.accessKey && s3.secretKey) {
    return new S3ObjectStore({
      endpoint: s3.endpoint,
      bucket: s3.bucket,
      region: s3.region,
      accessKey: s3.accessKey,
      secretKey: s3.secretKey,
      prefix: s3.prefix,
      forcePathStyle: s3.forcePathStyle,
    });
  }
  if (s3.endpoint || s3.bucket || s3.accessKey || s3.secretKey) {
    log.warn("object storage is only partly configured; uploads stay on the data volume", {
      endpoint: s3.endpoint ? "set" : "missing",
      bucket: s3.bucket ? "set" : "missing",
      accessKey: s3.accessKey ? "set" : "missing",
      secretKey: s3.secretKey ? "set" : "missing",
    });
  }
  return new DiskObjectStore(config.dataDir);
}
