import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

import type { Collection, Versioned } from "./types";

/**
 * Append-only JSONL with an in-memory projection — **a test double, not the store**.
 *
 * The application's store is SQL (0007), created in `src/index.ts` from `createSqlStore`.
 * This implementation survives because route tests want a store that needs no container
 * and no migrations, and rewriting them all at once would hide behaviour changes behind a
 * mechanical edit. It implements the same async `Collection` contract, so a test proves
 * the route's logic rather than the double's.
 *
 * It shares `ConflictError`/`NotFoundError` with the SQL collections on purpose: a route
 * that handles a conflict does not care which store raised it.
 *
 * Every mutation is appended and fsynced before it is visible, so a process
 * that dies mid-request loses at most the request that was in flight. The
 * snapshot is written to a temporary file and renamed, which is atomic on one
 * filesystem; it records the log offset so boot reads the snapshot and then
 * only the tail.
 *
 * Logs are never truncated. A snapshot is a cache, not a replacement: disk
 * growth is the price of never having a window where the snapshot and the log
 * disagree. At this product's scale that is a few megabytes.
 */

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class CorruptStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorruptStoreError";
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export interface SnapshotSection<T> {
  offset: number;
  records: T[];
}

type LogLine =
  { op: "put"; record: Versioned } | { op: "delete"; id: string; version: number; at: number };

function fsyncPath(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class JsonlCollection<T extends Versioned> implements Collection<T> {
  readonly #file: string;
  readonly #map = new Map<string, T>();
  readonly #onWrite: () => void;
  readonly #allowCorruptTail: boolean;
  #offset = 0;
  #corrupt: string | undefined;

  constructor(file: string, onWrite: () => void, allowCorruptTail: boolean) {
    this.#file = file;
    this.#onWrite = onWrite;
    this.#allowCorruptTail = allowCorruptTail;
    mkdirSync(dirname(file), { recursive: true });
  }

  load(section?: SnapshotSection<T>): void {
    if (section) {
      for (const record of section.records) this.#map.set(record.id, record);
      this.#offset = section.offset;
    }

    this.#replay();
  }

  #replay(): void {
    const size = existsSync(this.#file) ? statSync(this.#file).size : 0;

    if (this.#offset > size) {
      throw new CorruptStoreError(
        `${this.#file}: snapshot offset ${this.#offset} is beyond the ${size}-byte log`,
      );
    }

    if (size === this.#offset) {
      this.#offset = size;
      return;
    }

    const bytes = readFileSync(this.#file).subarray(this.#offset);
    const text = new TextDecoder().decode(bytes);
    let valid = this.#offset;
    const lines = text.split("\n");
    const endsCleanly = text.endsWith("\n");

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index] ?? "";
      if (line === "") continue;

      const lineBytes = new TextEncoder().encode(line).length;
      const isLast = index === lines.length - 1;

      // A write that died before its newline is a partial record, even when
      // the bytes happen to parse. Never append onto it.
      if (isLast && !endsCleanly) {
        this.#corrupt = `${this.#file}: partial final line at byte ${valid}`;
        break;
      }

      try {
        const parsed = JSON.parse(line) as LogLine;
        if (parsed.op === "put" && parsed.record) {
          this.#map.set(parsed.record.id, parsed.record as T);
        } else if (parsed.op === "delete" && typeof parsed.id === "string") {
          this.#map.delete(parsed.id);
        } else {
          throw new Error("unrecognised log line");
        }
        valid += lineBytes + 1;
      } catch (failure) {
        // A partial final line is the expected crash shape. Keep the valid
        // prefix, refuse writes until a person has looked at it.
        this.#corrupt = `${this.#file}: ${(failure as Error).message} at byte ${valid}`;
        break;
      }
    }

    this.#offset = valid;
  }

  corruption(): string | undefined {
    return this.#corrupt;
  }

  #assertWritable(): void {
    if (this.#corrupt && !this.#allowCorruptTail) {
      throw new CorruptStoreError(`${this.#corrupt}; refusing to append until it is acknowledged`);
    }
  }

  #append(line: string): void {
    const payload = `${line}\n`;
    const fd = openSync(this.#file, "a");
    try {
      writeSync(fd, payload);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    this.#offset += Buffer.byteLength(payload, "utf8");
    this.#onWrite();
  }

  async get(id: string): Promise<T | undefined> {
    return this.#map.get(id);
  }

  async has(id: string): Promise<boolean> {
    return this.#map.has(id);
  }

  async list(): Promise<T[]> {
    return [...this.#map.values()];
  }

  async listByIds(ids: readonly string[]): Promise<T[]> {
    const records: T[] = [];
    for (const id of new Set(ids)) {
      const record = this.#map.get(id);
      if (record) records.push(record);
    }
    return records;
  }

  async nextVersion(id: string): Promise<number> {
    return (this.#map.get(id)?.version ?? 0) + 1;
  }

  async put(record: T, expectedVersion?: number): Promise<T> {
    this.#assertWritable();

    const current = this.#map.get(record.id);

    if (expectedVersion !== undefined) {
      if (expectedVersion === 0) {
        if (current) throw new ConflictError(`${record.id} already exists`);
      } else if (!current || current.version !== expectedVersion) {
        throw new ConflictError(
          `${record.id} is at version ${current?.version ?? 0}, expected ${expectedVersion}`,
        );
      }
    }

    if (current && record.version <= current.version) {
      throw new ConflictError(
        `${record.id} version ${record.version} is not newer than ${current.version}`,
      );
    }

    this.#append(JSON.stringify({ op: "put", record }));
    this.#map.set(record.id, record);
    return record;
  }

  async delete(id: string, expectedVersion?: number): Promise<void> {
    this.#assertWritable();

    const current = this.#map.get(id);
    if (!current) throw new NotFoundError(`${id} does not exist`);

    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictError(
        `${id} is at version ${current.version}, expected ${expectedVersion}`,
      );
    }

    this.#append(
      JSON.stringify({
        op: "delete",
        id,
        version: current.version + 1,
        at: Date.now(),
      }),
    );
    this.#map.delete(id);
  }

  async size(): Promise<number> {
    return this.#map.size;
  }

  async snapshotState(): Promise<SnapshotSection<T>> {
    return { offset: this.#offset, records: [...this.#map.values()] };
  }
}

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
