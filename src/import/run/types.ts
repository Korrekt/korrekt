/**
 * The shapes an import passes around: what it writes, what it reports, and the state one
 * run carries between records (0068). Separate from the passes so each can name them
 * without importing whichever pass happens to come first.
 */

import type { AuthorMap } from "../authors";
import type { FetchFromRemoteInput, RefFetchOutcome } from "../../enroute/api/client";
import type { ImportLedger, ImportLedgerEntry, ImportSourceType } from "../ledger";
import type { SourceClient } from "../source";
import type { Collection, RepoStore, Store, Versioned } from "../../store/types";

export interface ImportEnroute {
  createRepository(input: { key: string; defaultBranch?: string }): Promise<unknown>;
  /** Optional only so a test fake that never fetches can omit it; a deployment's client has it. */
  getRepository?(key: string): Promise<unknown>;
  fetchFromRemote?(input: FetchFromRemoteInput): Promise<RefFetchOutcome[]>;
}

export interface ImportTally {
  /** Created by this run; under `--dry-run`, what this run would create. */
  imported: number;
  /** Already in the ledger from an earlier run. */
  existing: number;
  /** Deliberately not imported: an unmapped author, or content the source did not have. */
  skipped: number;
  /** The store or Enroute refused a write. Legible failure, never a silent one. */
  failed: number;
}

export interface UnmappedAuthor {
  login: string;
  records: number;
  examples: string[];
}

export interface SkippedRecord {
  type: ImportSourceType;
  id: string;
  reason: string;
}

export interface ChangedRecord {
  type: ImportSourceType;
  id: string;
}

export interface ImportReport {
  dryRun: boolean;
  sourceApi: string;
  sourceRepository: string;
  targetRepository: string;
  repository: "created" | "would-create" | "exists";
  tallies: Record<ImportSourceType, ImportTally>;
  unmappedAuthors: UnmappedAuthor[];
  /**
   * Mapped Korrekt logins that have no account here yet. Not a failure: the record names
   * the login, and the profile resolves when that person signs in.
   */
  missingAccounts: string[];
  skipped: SkippedRecord[];
  failures: { type: ImportSourceType; id: string; message: string }[];
  /** Records whose source `updated_at` is newer than the one recorded at import. Not rewritten. */
  changed: ChangedRecord[];
  /** Target records found without a ledger row: left untouched, because import never overwrites. */
  preserved: ChangedRecord[];
  /** Things an operator should know that are not per-record failures. */
  notes: string[];
  /** Under `--dry-run`: the records that would be created, labelled for a person to read. */
  wouldCreate: { type: ImportSourceType; id: string; label: string }[];
  fetch?: {
    refs: number;
    rejected: { ref: string; message: string }[];
  };
}

export interface RunImportOptions {
  source: SourceClient;
  store: Store;
  ledger: ImportLedger;
  enroute: ImportEnroute;
  /** Source login → Korrekt login. Empty means every author is unmapped, which is honest. */
  authors: AuthorMap;
  /** The Korrekt owner; the source owner when omitted. */
  owner?: string;
  dryRun?: boolean;
  now?: () => number;
  /** Basic auth for the Git fetch. Forgejo accepts the API token as the password. */
  gitCredentials?: { username: string; password: string };
  /**
   * Create the owning group when the source owner is an organisation and this deployment
   * has no group by that name. Off by default: creating a namespace is a bigger decision
   * than importing one repository into it.
   */
  createOwner?: boolean;
  /**
   * A Korrekt login to administer the created group, for a source that does not say who
   * its owners are (Forgejo lists members, not owners).
   */
  ownerAdmin?: string;
}

export interface RecordTarget {
  type: ImportSourceType;
  sourceId: string;
  sourceUpdatedAt?: number;
  targetKind: string;
  targetId: string;
  targetNumber?: number;
  /** A human name for the dry run: "issue #12", never used as a key. */
  label?: string;
}

export interface RecordInput<T extends Versioned> extends RecordTarget {
  collection: Collection<T>;
  record: T;
}

export interface Context {
  /** The source repository's base URL: what the ledger keys objects by. */
  sourceBase: string;
  /** The API root, for making requests. */
  sourceApi: string;
  targetKey: string;
  store: Store;
  repository: RepoStore;
  ledger: ImportLedger;
  entries: Map<string, ImportLedgerEntry>;
  authors: AuthorMap;
  report: ImportReport;
  dryRun: boolean;
  now: () => number;
  unmapped: Map<string, UnmappedAuthor>;
  /**
   * Subjects whose children may be imported. A subject found already present without a
   * ledger row is deliberately not in this set: its comments would otherwise attach to
   * somebody else's record.
   */
  safeIssues: Set<number>;
  safePulls: Set<number>;
}
