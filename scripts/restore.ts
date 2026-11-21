/**
 * Verify a snapshot and produce the configuration that restores it.
 *
 *   bun run restore --from /backups/2026-11-21
 *
 * rqlite restores through `-auto-restore`, and verified against the pinned image that
 * option accepts S3/GCS only — not a local path. So this script does the two things that
 * must happen before a cluster is started: it checks the snapshot against the manifest,
 * and it refuses a database whose schema version this binary does not know. Then it
 * prints the exact configuration to hand rqlite.
 *
 * Refusing is the point: an older binary opening a newer database guesses at columns and
 * corrupts the record it was meant to preserve.
 */

import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

const from = flag("from");
if (!from) {
  console.error("usage: bun run restore --from <snapshot directory> [--s3-url s3://bucket/key]");
  process.exit(1);
}

const manifestPath = join(from, "manifest.json");
if (!existsSync(manifestPath)) {
  console.error(`no manifest at ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  version: number;
  store?: string;
  files: Array<{ path: string; size: number; sha256: string }>;
};

let file: string | undefined;
for (const entry of manifest.files) {
  const path = join(from, entry.path);
  if (!existsSync(path)) {
    console.error(`missing ${entry.path} named by the manifest`);
    process.exit(1);
  }
  const bytes = readFileSync(path);
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (sha256 !== entry.sha256) {
    console.error(`${entry.path} does not match its checksum; refusing to restore`);
    process.exit(1);
  }
  if (bytes.length !== entry.size) {
    console.error(`${entry.path} is ${bytes.length} bytes, manifest says ${entry.size}`);
    process.exit(1);
  }
  file = path;
}

if (!file) {
  console.error("the manifest names no files");
  process.exit(1);
}

let found: number;
try {
  const db = new Database(file, { readonly: true });
  found = Number(
    (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
      version: number | null;
    } | null)?.version ?? 0,
  );
  db.close();
} catch (error) {
  console.error(`the snapshot cannot be read: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

if (found !== EXPECTED_SCHEMA_VERSION) {
  console.error(
    `the snapshot holds schema ${found} and this binary speaks ${EXPECTED_SCHEMA_VERSION}. ` +
      "Restore it with the binary that matches, or restore and then upgrade.",
  );
  process.exit(1);
}

const s3 = flag("s3-url") ?? "s3://BUCKET/korrekt/store.db";
console.log(`Verified ${file} (schema ${found}, checksum ok).`);
console.log("");
console.log("Start a fresh rqlite node with this configuration as -auto-restore:");
console.log(
  JSON.stringify(
    {
      version: 1,
      type: "s3",
      timeout: "60s",
      continue_on_failure: false,
      sub: {
        access_key_id: "$ACCESS_KEY_ID",
        secret_access_key: "$SECRET_ACCESS_KEY",
        region: "$BUCKET_REGION",
        bucket: "$BUCKET_NAME",
        path: s3.replace(/^s3:\/\/[^/]+\//, ""),
      },
    },
    null,
    2,
  ),
);
console.log("");
console.log(
  "Only the node that becomes leader loads the data; the rest replicate it. The load is " +
    "memory-hungry for large databases — watch the node while it starts.",
);
