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
 * storage is the operator's step until Korrekt owns an object-store client; the restore
 * script emits the rqlite `-auto-restore` configuration for the uploaded file.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { config } from "../src/config";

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

mkdirSync(out, { recursive: true });

const response = await fetch(`${config.storeUrl}/db/backup?level=strong`);
if (!response.ok) {
  const body = (await response.text()).slice(0, 200);
  // A store that has never accepted a write answers `400 store not open`. There is
  // nothing to back up yet, and saying so is better than shipping an empty file.
  console.error(`backup failed: ${response.status} ${body}`);
  process.exit(1);
}

const snapshot = new Uint8Array(await response.arrayBuffer());
const header = new TextDecoder().decode(snapshot.slice(0, 15));
if (header !== "SQLite format 3") {
  console.error("backup failed: the answer is not a SQLite database");
  process.exit(1);
}

const file = join(out, "store.db");
writeFileSync(file, snapshot);

const bytes = readFileSync(file);
const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const manifest = {
  version: 2,
  createdAt: new Date().toISOString(),
  store: config.storeUrl,
  files: [{ path: relative(out, file), size: bytes.length, sha256 }],
};

writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));

console.log(`Snapshot written to ${file} (${bytes.length} bytes, sha256 ${sha256.slice(0, 12)}…)`);
console.log("Upload it to object storage, then restore with `bun run restore`.");
console.log("The Enroute volume is separate; back it up with the Enroute procedure.");
