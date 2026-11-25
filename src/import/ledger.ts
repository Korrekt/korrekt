/**
 * The import ledger (0068).
 *
 * One row per source object this deployment has imported. The importer asks before it
 * writes and records after it writes, which is what makes an interrupted run resumable
 * instead of duplicating. The key is the source's own identity, never the target's: a
 * second run has to be able to ask "have I seen this source object?" without knowing
 * what it became here.
 */

import type { SqlDriver } from "../store/sql";

export type ImportSourceType =
  | "repository"
  | "refs"
  | "label"
  | "milestone"
  | "issue"
  | "comment"
  | "pull"
  | "review"
  | "review-comment"
  | "release"
  | "asset"
  | "organisation"
  | "team"
  | "collaborator"
  | "webhook";

export const IMPORT_SOURCE_TYPES: ImportSourceType[] = [
  "repository",
  "refs",
  "label",
  "milestone",
  "issue",
  "comment",
  "pull",
  "review",
  "review-comment",
  "release",
  "asset",
  "organisation",
  "team",
  "collaborator",
  "webhook",
];

export interface ImportLedgerEntry {
  sourceBase: string;
  sourceType: ImportSourceType;
  sourceId: string;
  repository: string;
  targetKind: string;
  targetId: string;
  targetNumber?: number;
  /** The source's own timestamp at the time of import, for reporting later changes. */
  sourceUpdatedAt?: number;
  importedAt: number;
}

export interface ImportLedger {
  /** Every entry for one source, keyed by `type:id` so a run reads the ledger once. */
  entries(sourceBase: string): Promise<Map<string, ImportLedgerEntry>>;
  record(entry: ImportLedgerEntry): Promise<void>;
}

export function ledgerKey(type: ImportSourceType, id: string): string {
  return `${type}:${id}`;
}

export function createImportLedger(driver: SqlDriver): ImportLedger {
  return {
    async entries(sourceBase) {
      const rows = await driver.query<{
        source_base: string;
        source_type: string;
        source_id: string;
        repository: string;
        target_kind: string;
        target_id: string;
        target_number: number | null;
        source_updated_at: number | null;
        imported_at: number;
      }>(
        `SELECT source_base, source_type, source_id, repository, target_kind, target_id,
                target_number, source_updated_at, imported_at
           FROM import_ledger
          WHERE source_base = ?`,
        [sourceBase],
        "strong",
      );

      const entries = new Map<string, ImportLedgerEntry>();
      for (const row of rows) {
        const entry: ImportLedgerEntry = {
          sourceBase: row.source_base,
          sourceType: row.source_type as ImportSourceType,
          sourceId: row.source_id,
          repository: row.repository,
          targetKind: row.target_kind,
          targetId: row.target_id,
          ...(row.target_number !== null ? { targetNumber: Number(row.target_number) } : {}),
          ...(row.source_updated_at !== null
            ? { sourceUpdatedAt: Number(row.source_updated_at) }
            : {}),
          importedAt: Number(row.imported_at),
        };
        entries.set(ledgerKey(entry.sourceType, entry.sourceId), entry);
      }
      return entries;
    },

    async record(entry) {
      await driver.execute(
        `INSERT INTO import_ledger
           (source_base, source_type, source_id, repository, target_kind, target_id,
            target_number, source_updated_at, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.sourceBase,
          entry.sourceType,
          entry.sourceId,
          entry.repository,
          entry.targetKind,
          entry.targetId,
          entry.targetNumber ?? null,
          entry.sourceUpdatedAt ?? null,
          entry.importedAt,
        ],
      );
    },
  };
}
