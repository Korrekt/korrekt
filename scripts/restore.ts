/**
 * Verify a snapshot, then either load it into a fresh cluster or produce the
 * configuration that restores it.
 *
 *   bun run restore --from /backups/2026-11-21 --load http://restore-rqlite:4001
 *   bun run restore --from /backups/2026-11-21 [--s3-url s3://bucket/korrekt/store.db]
 *
 * Two honest paths, because rqlite has two:
 *
 * - `--load` uploads the SQLite file to `POST /db/load`. This is what a drill uses: it
 *   works with no bucket, and it is the same file verification just approved. It replaces
 *   the node's data, so the target must be a fresh, empty node.
 * - Without `--load`, `-auto-restore` is printed, because that is the configuration a
 *   production cluster starts with and it accepts S3/GCS only — not a local path.
 *
 * Refusing is the point: an older binary opening a newer database guesses at columns.
 */

import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import {
  autoRestoreConfig,
  loadSnapshot,
  snapshotSchema,
  verifySnapshot,
} from "../src/store/snapshot";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

const from = flag("from");
if (!from) {
  console.error(
    "usage: bun run restore --from <snapshot directory> [--load <rqlite-url>] [--s3-url s3://bucket/key]",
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

console.log(`Verified ${verified.file} (schema ${verified.schema}, checksum ok).`);

const load = flag("load");
if (load) {
  const bytes = new Uint8Array(await Bun.file(verified.file).arrayBuffer());
  try {
    await loadSnapshot(load, bytes);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  console.log(`Loaded ${bytes.length} bytes into ${load}.`);
  console.log("");
  console.log("Start the app against that store. It re-applies the schema gate on boot and");
  console.log("refuses to serve if the version disagrees, so this cannot be half-restored.");
  process.exit(0);
}

const s3 = flag("s3-url") ?? "s3://BUCKET/korrekt/store.db";
console.log("");
console.log("Start a fresh rqlite node with this configuration as -auto-restore:");
console.log(JSON.stringify(autoRestoreConfig(s3), null, 2));
console.log("");
console.log(
  "Only the node that becomes leader loads the data; the rest replicate it. The load is " +
    "memory-hungry for large databases — watch the node while it starts.",
);
console.log("For a local file with no bucket, restart the fresh node with `--load <url>` instead.");
