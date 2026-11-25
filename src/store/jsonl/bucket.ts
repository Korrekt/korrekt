import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Versioned } from "../types";
import { CorruptStoreError } from "./errors";
import { fsyncPath, JsonlCollection, type SnapshotSection } from "./collection";

/**
 * A directory of collections with one snapshot. One bucket is one repository,
 * or the deployment-wide records.
 */
interface SnapshotFile {
  version: 1;
  collections: Record<string, SnapshotSection<Versioned>>;
}

/**
 * A directory of collections with one snapshot. One bucket is one repository,
 * or the deployment-wide records.
 */
export class Bucket {
  readonly #dir: string;
  readonly #snapshotFile: string;
  readonly #collections = new Map<string, JsonlCollection<Versioned>>();
  readonly #allowCorruptTail: boolean;
  readonly #threshold: number;
  #writes = 0;

  constructor(
    dir: string,
    snapshotName: string,
    options: { allowCorruptTail?: boolean; threshold?: number } = {},
  ) {
    this.#dir = dir;
    this.#snapshotFile = join(dir, snapshotName);
    this.#allowCorruptTail = options.allowCorruptTail ?? false;
    this.#threshold = options.threshold ?? 2000;
    mkdirSync(dir, { recursive: true });
  }

  add<T extends Versioned>(name: string, file: string): JsonlCollection<T> {
    const collection = new JsonlCollection<T>(
      join(this.#dir, file),
      () => this.#wrote(),
      this.#allowCorruptTail,
    );
    this.#collections.set(name, collection as JsonlCollection<Versioned>);
    return collection;
  }

  load(): void {
    const snapshot = this.#readSnapshot();

    for (const [name, collection] of this.#collections) {
      const section = snapshot?.collections[name] as SnapshotSection<Versioned> | undefined;
      collection.load(section);
    }
  }

  #readSnapshot(): SnapshotFile | undefined {
    if (!existsSync(this.#snapshotFile)) return undefined;

    try {
      const parsed = JSON.parse(readFileSync(this.#snapshotFile, "utf8")) as SnapshotFile;
      if (parsed.version !== 1) {
        throw new Error(`unsupported snapshot version ${parsed.version}`);
      }
      return parsed;
    } catch (failure) {
      // A corrupt snapshot is not a corrupt tail: rebuilding it would mean
      // guessing. Stop, and let an operator remove it deliberately.
      throw new CorruptStoreError(`${this.#snapshotFile}: ${(failure as Error).message}`);
    }
  }

  #wrote(): void {
    this.#writes++;
    if (this.#writes >= this.#threshold) void this.flush();
  }

  async flush(): Promise<void> {
    const collections: Record<string, SnapshotSection<Versioned>> = {};
    for (const [name, collection] of this.#collections) {
      collections[name] = await collection.snapshotState();
    }

    const temp = `${this.#snapshotFile}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, collections } satisfies SnapshotFile));
    fsyncPath(temp);
    renameSync(temp, this.#snapshotFile);

    this.#writes = 0;
  }

  corruption(): string | undefined {
    for (const collection of this.#collections.values()) {
      const corruption = collection.corruption();
      if (corruption) return corruption;
    }
    return undefined;
  }
}
