import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchFromRemoteInput } from "../../src/enroute/api/client";
import { type AuthorMap } from "../../src/import/authors";
import { createImportLedger, type ImportLedger } from "../../src/import/ledger";
import { runImport, type ImportEnroute, type ImportReport } from "../../src/import/run";
import type { SourceClient } from "../../src/import/source";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import type { Store } from "../../src/store/types";
import { KEY, NOW, SOURCE, closers, dirs, fixture, releaseFixture } from "./fixtures";
import type { Fixture } from "./fixtures";

export function fakeSource(data: Fixture): SourceClient {
  return {
    apiBase: SOURCE,
    async repository() {
      return data.repository;
    },
    async labels() {
      return data.labels;
    },
    async milestones() {
      return data.milestones;
    },
    async issues() {
      return data.issues;
    },
    async pulls() {
      return data.pulls;
    },
    async comments(number) {
      return data.comments.get(number) ?? [];
    },
    async reviews(number) {
      return data.reviews.get(number) ?? [];
    },
    async reviewComments(number) {
      return data.reviewComments.get(number) ?? [];
    },
    async releases() {
      return data.releases;
    },
    async organisation() {
      return data.organisation;
    },
    async teams() {
      return data.teams ?? [];
    },
    async collaborators() {
      return data.collaborators ?? [];
    },
    async hooks() {
      return data.hooks ?? [];
    },
    async downloadAsset(asset, path) {
      data.assetDownloads.push(asset.id);
      if (data.assetFailures.has(asset.id)) {
        throw new Error(`the source answered 403 for asset "${asset.name}"`);
      }
      const bytes = data.assetBytes.get(asset.id) ?? new Uint8Array();
      await Bun.write(path, bytes);
      if (data.assetCrashes.has(asset.id)) {
        // Bytes landed, the process did not: the shape a killed run leaves behind.
        throw new Error("the import was interrupted after the bytes landed");
      }
      return { size: bytes.length, contentType: asset.contentType ?? "application/octet-stream" };
    },
  };
}

export function fakeEnroute(): ImportEnroute & {
  created: { key: string; defaultBranch?: string }[];
  fetches: FetchFromRemoteInput[];
} {
  return {
    created: [],
    fetches: [],
    async createRepository(input) {
      this.created.push(input);
      return { key: input.key, defaultBranch: input.defaultBranch, objectFormat: "sha1" };
    },
    async getRepository(key) {
      return this.created.some((entry) => entry.key === key) ? { key } : undefined;
    },
    async fetchFromRemote(input) {
      this.fetches.push(input);
      return [{ ref: "refs/heads/main", status: "STATUS_UPDATED" }];
    },
  };
}

export const AUTHORS: AuthorMap = new Map([
  ["alice", "alice"],
  ["bob", "bob"],
]);

export async function harness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-import-"));
  dirs.push(dir);
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({ driver, now: () => NOW, dataDir: dir });
  closers.push(() => store.close());
  // The target owner must be an account or a group before anything is created. Tests
  // that need the other cases remove this row or add a group.
  await store.users.put({ id: "acme", version: 1, login: "acme", updatedAt: NOW }, 0);
  const data = fixture();
  return {
    store,
    ledger: createImportLedger(driver),
    data,
    source: fakeSource(data),
    enroute: fakeEnroute(),
  };
}

export async function run(
  harness: Harness,
  dryRun = false,
  extra: Partial<Parameters<typeof runImport>[0]> = {},
): Promise<ImportReport> {
  return await runImport({
    source: harness.source,
    store: harness.store as Store,
    ledger: harness.ledger,
    enroute: harness.enroute,
    authors: AUTHORS,
    ...(dryRun ? { dryRun: true } : {}),
    ...extra,
    now: () => NOW,
    gitCredentials: { username: "x-access-token", password: "token" },
  });
}

export async function snapshot(store: SqlStore): Promise<string> {
  const repo = store.repo(KEY);
  return JSON.stringify({
    meta: await store.repositories.get(KEY),
    labels: await repo.labels.list(),
    milestones: await repo.milestones.list(),
    issues: await repo.issues.list(),
    comments: await repo.comments.list(),
    pulls: await repo.pulls.list(),
    reviews: await repo.reviews.list(),
    reviewComments: await repo.reviewComments.list(),
  });
}

export function withReleases(h: Harness): void {
  h.data.releases = [releaseFixture()];
  h.data.assetBytes.set("9101", new TextEncoder().encode("hello"));
  h.data.assetBytes.set("9102", new TextEncoder().encode("notes123"));
}

export function assetFile(h: Harness, releaseId: string, assetId: string, name: string): string {
  return join(h.store.repo(KEY).assetsDir(releaseId), `${assetId}-${name}`);
}

export interface Harness {
  store: SqlStore;
  ledger: ImportLedger;
  data: Fixture;
  source: SourceClient;
  enroute: ReturnType<typeof fakeEnroute>;
}
