/**
 * Snapshot backup and verification (0007).
 *
 * A backup is rqlite's own consistent SQLite file, not a copy of a directory: the store
 * has no per-node state worth copying, and a copied directory would be a copy of one
 * replica's view. The verification half is what makes a restore safe — checksums and a
 * schema-version gate, both before a cluster is allowed to open the file.
 */

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

export interface SnapshotManifest {
  version: number;
  createdAt: string;
  store: string;
  files: Array<{ path: string; size: number; sha256: string }>;
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** `GET /db/backup?level=strong`, with the answer's shape checked rather than assumed. */
export async function fetchSnapshot(
  storeUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  const response = await fetchImpl(`${storeUrl.replace(/\/+$/, "")}/db/backup?level=strong`);
  if (!response.ok) {
    const body = (await response.text()).slice(0, 200);
    // A store that has never taken a write answers `400 store not open`: there is
    // nothing to back up, which is different from a broken backup.
    throw new SnapshotError(`backup failed: ${response.status} ${body}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (new TextDecoder().decode(bytes.slice(0, 15)) !== "SQLite format 3") {
    throw new SnapshotError("backup failed: the answer is not a SQLite database");
  }
  return bytes;
}

export function writeSnapshot(
  out: string,
  bytes: Uint8Array,
  storeUrl: string,
  now: Date = new Date(),
): SnapshotManifest {
  mkdirSync(out, { recursive: true });
  const file = join(out, "store.db");
  writeFileSync(file, bytes);
  const manifest: SnapshotManifest = {
    version: 2,
    createdAt: now.toISOString(),
    store: storeUrl,
    files: [{ path: relative(out, file), size: bytes.length, sha256: sha256(bytes) }],
  };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

export interface VerifiedSnapshot {
  file: string;
  manifest: SnapshotManifest;
  schema: number;
}

/**
 * Checks every file against the manifest and reads the snapshot's schema version.
 * Refuses to go further on a checksum mismatch or a version this binary cannot open.
 */
export function verifySnapshot(
  from: string,
  expectedSchema: number,
  storedSchema: (file: string) => number,
): VerifiedSnapshot {
  const manifestPath = join(from, "manifest.json");
  if (!existsSync(manifestPath)) throw new SnapshotError(`no manifest at ${manifestPath}`);

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as SnapshotManifest;
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new SnapshotError("the manifest names no files");
  }

  let file: string | undefined;
  for (const entry of manifest.files) {
    const path = join(from, entry.path);
    if (!existsSync(path)) throw new SnapshotError(`missing ${entry.path} named by the manifest`);
    const bytes = readFileSync(path);
    if (bytes.length !== entry.size) {
      throw new SnapshotError(
        `${entry.path} is ${bytes.length} bytes, manifest says ${entry.size}`,
      );
    }
    if (sha256(bytes) !== entry.sha256) {
      throw new SnapshotError(`${entry.path} does not match its checksum; refusing to restore`);
    }
    file ??= path;
  }
  if (!file) throw new SnapshotError("the manifest names no files");

  const schema = storedSchema(file);
  if (schema !== expectedSchema) {
    throw new SnapshotError(
      `the snapshot holds schema ${schema} and this binary speaks ${expectedSchema}. ` +
        "Restore it with the binary that matches, or restore and then upgrade.",
    );
  }

  return { file, manifest, schema };
}

/** The snapshot is a SQLite file, so its own version table is the honest source. */
export function snapshotSchema(file: string): number {
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
      version: number | null;
    } | null;
    return Number(row?.version ?? 0);
  } catch (error) {
    throw new SnapshotError(
      `the snapshot cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    db?.close();
  }
}

/** The rqlite `-auto-restore` document for a snapshot uploaded to S3. */
export function autoRestoreConfig(s3Url: string): Record<string, unknown> {
  return {
    version: 1,
    type: "s3",
    timeout: "60s",
    continue_on_failure: false,
    sub: {
      access_key_id: "$ACCESS_KEY_ID",
      secret_access_key: "$SECRET_ACCESS_KEY",
      region: "$BUCKET_REGION",
      bucket: "$BUCKET_NAME",
      path: s3Url.replace(/^s3:\/\/[^/]+\//, ""),
    },
  };
}
