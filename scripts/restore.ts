/**
 * Restore a backup made by `bun run backup`.
 *
 *   bun run restore --from /backups/korrekt-2026-11-19 --to ./data
 *
 * Every file is checked against the manifest before anything is written, and
 * a non-empty target is refused unless --force is given. A restore that
 * silently merges two stores is worse than a failed restore.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import { config } from "../src/config";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};

const from = flag("from");
if (!from) {
  console.error("usage: bun run restore --from <backup> [--to <data-dir>] [--force]");
  process.exit(1);
}

const to = flag("to") ?? config.dataDir;
const force = args.includes("--force");
const source = join(from, "data");
const manifestPath = join(from, "manifest.json");

if (!existsSync(source) || !existsSync(manifestPath)) {
  console.error(`${from} is not a Korrekt backup: data/ or manifest.json is missing`);
  process.exit(1);
}

interface Manifest {
  version: number;
  files: Array<{ path: string; size: number; sha256: string }>;
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
if (manifest.version !== 1) {
  console.error(`unsupported manifest version ${manifest.version}`);
  process.exit(1);
}

for (const file of manifest.files) {
  const path = join(source, file.path);
  if (!existsSync(path)) {
    console.error(`missing ${file.path}`);
    process.exit(1);
  }
  const bytes = readFileSync(path);
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (bytes.length !== file.size || digest !== file.sha256) {
    console.error(`checksum mismatch: ${file.path}`);
    process.exit(1);
  }
}

if (existsSync(to) && readdirSync(to).length > 0) {
  if (!force) {
    console.error(`${to} is not empty; pass --force to replace it`);
    process.exit(1);
  }
  rmSync(to, { recursive: true, force: true });
}

mkdirSync(to, { recursive: true });
cpSync(source, to, { recursive: true });

console.log(`Restored ${manifest.files.length} files to ${to}`);
console.log("Start the app, then confirm with `bun test` and a repository read.");
