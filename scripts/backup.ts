/**
 * Take a store snapshot.
 *
 *   bun run backup --out /backups/2026-11-21
 *
 * The store is rqlite (0007), so a backup is rqlite's own consistent SQLite snapshot,
 * not a copy of a data directory: `GET /db/backup?level=strong` is answered by the
 * leader and describes one point in time.
 *
 * The snapshot is written beside a manifest with its checksum. Uploading it to object
 * storage is the operator's step until Korrekt owns an object-store client; `restore`
 * emits the rqlite `-auto-restore` configuration for the uploaded file.
 */

import { config } from "../src/config";
import { fetchSnapshot, writeSnapshot } from "../src/store/snapshot";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

const out = flag("out");
if (!out) {
  console.error("usage: bun run backup --out <directory>");
  process.exit(1);
}

const bytes = await fetchSnapshot(config.storeUrl).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});

const manifest = writeSnapshot(out, bytes, config.storeUrl);
const file = manifest.files[0];

console.log(`Snapshot written to ${out}/${file?.path} (${file?.size} bytes).`);
console.log(`sha256 ${file?.sha256}`);
console.log("Upload it to object storage, then restore with `bun run restore`.");
console.log("The Enroute volume is separate; back it up with the Enroute procedure.");
