/**
 * Back up Korrekt's review state.
 *
 * Stop the app first. The store takes its writer lock here, which is the same
 * one the app uses: two writers are forbidden (D7). The snapshot is flushed
 * before the copy, so the backup is a consistent view rather than a log that
 * grew while it was being read.
 *
 *   bun run backup --out /backups/korrekt-2026-11-19
 */

import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { config } from "../src/config";
import { createJsonlStore } from "../src/store/store";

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

const dataDir = config.dataDir;
mkdirSync(out, { recursive: true });

const store = createJsonlStore({ dataDir });
store.flush();
store.close();

const target = join(out, "data");
cpSync(dataDir, target, { recursive: true });

interface ManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

const files: ManifestEntry[] = walk(target)
  .map((file) => {
    const bytes = readFileSync(file);
    return {
      path: relative(target, file),
      size: bytes.length,
      sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
    };
  })
  .sort((left, right) => left.path.localeCompare(right.path));

writeFileSync(
  join(out, "manifest.json"),
  JSON.stringify(
    {
      version: 1,
      createdAt: new Date().toISOString(),
      source: dataDir,
      files,
    },
    null,
    2,
  ),
);

const bytes = files.reduce((sum, file) => sum + file.size, 0);
console.log(`Backed up ${files.length} files (${bytes} bytes) to ${out}`);
console.log("The Enroute volume is separate; back it up with the Enroute procedure.");
