/**
 * Verify a snapshot and produce the configuration that restores it.
 *
 *   bun run restore --from /backups/2026-11-21 [--s3-url s3://bucket/korrekt/store.db]
 *
 * rqlite restores through `-auto-restore`, and verified against the pinned image that
 * option accepts S3/GCS only — not a local path. So this script does the two things that
 * must happen before a cluster starts: check the snapshot against its manifest, and
 * refuse a database whose schema version this binary does not know. Then it prints the
 * exact configuration to hand rqlite.
 *
 * Refusing is the point: an older binary opening a newer database guesses at columns.
 */

import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { autoRestoreConfig, snapshotSchema, verifySnapshot } from "../src/store/snapshot";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

const from = flag("from");
if (!from) {
  console.error(
    "usage: bun run restore --from <snapshot directory> [--s3-url s3://bucket/key]",
  );
  process.exit(1);
}

let verified;
try {
  verified = verifySnapshot(from, EXPECTED_SCHEMA_VERSION, snapshotSchema);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const s3 = flag("s3-url") ?? "s3://BUCKET/korrekt/store.db";
console.log(`Verified ${verified.file} (schema ${verified.schema}, checksum ok).`);
console.log("");
console.log("Start a fresh rqlite node with this configuration as -auto-restore:");
console.log(JSON.stringify(autoRestoreConfig(s3), null, 2));
console.log("");
console.log(
  "Only the node that becomes leader loads the data; the rest replicate it. The load is " +
    "memory-hungry for large databases — watch the node while it starts.",
);
