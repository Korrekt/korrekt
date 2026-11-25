/**
 * What every import pass shares: the tallies, the author map, the ledger, and the one
 * write that never overwrites (0068).
 *
 * `importRecord` is here rather than in a pass because it is the rule the whole import
 * rests on: `expectedVersion = 0` makes the store refuse a duplicate, and the audit entry
 * is written in the same transaction as the record (0038).
 */

import { mkdirSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";

import { putWithAuditInput } from "../../api/v3/helpers";
import { importedActor } from "../authors";
import {
  IMPORT_SOURCE_TYPES,
  ledgerKey,
  type ImportLedgerEntry,
  type ImportSourceType,
} from "../ledger";
import type { SourceUser } from "../source";
import { ConflictError } from "../../store/jsonl";
import type { Actor, RepoStore, Versioned } from "../../store/types";
import type { Context, ImportTally, RecordInput, RecordTarget } from "./types";

/** The synthetic creator of an imported repository: the import is the actor, not a person. */
export const IMPORT_ACTOR: Actor = { sub: "import", login: "import", name: "Import" };

/** A repository name both products accept, and Korrekt's own rule. */
export const REPOSITORY_NAME = /^[A-Za-z0-9._-]+$/;
export const OWNER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const PREFIXES = ["refs/heads/", "refs/tags/"];

function emptyTally(): ImportTally {
  return { imported: 0, existing: 0, skipped: 0, failed: 0 };
}

export function emptyTallies(): Record<ImportSourceType, ImportTally> {
  return Object.fromEntries(IMPORT_SOURCE_TYPES.map((type) => [type, emptyTally()])) as Record<
    ImportSourceType,
    ImportTally
  >;
}

export function noteUnmapped(context: Context, login: string, where: string): void {
  const entry = context.unmapped.get(login.toLowerCase()) ?? {
    login,
    records: 0,
    examples: [],
  };
  entry.records += 1;
  if (entry.examples.length < 5) entry.examples.push(where);
  context.unmapped.set(login.toLowerCase(), entry);
}

/** The mapped Korrekt login, without reporting. Used for counting before writing. */
export function mappedLogin(context: Context, login: string | undefined): string | undefined {
  if (!login) return undefined;
  return context.authors.get(login.toLowerCase());
}

export function actorFor(
  context: Context,
  user: SourceUser | undefined,
  where: string,
): { ok: true; actor: Actor } | { ok: false; reason: string } {
  if (!user) return { ok: false, reason: "the source record has no author" };
  const login = mappedLogin(context, user.login);
  if (!login) {
    noteUnmapped(context, user.login, where);
    return {
      ok: false,
      reason: `author "${user.login}" has no entry in --users, so the record was not attributed`,
    };
  }
  return { ok: true, actor: importedActor(context.sourceBase, user.login, login) };
}

/** Assignees and reviewers are not the author, but an unmapped one is still reported. */
export function mappedLogins(context: Context, users: SourceUser[], where: string): string[] {
  const result: string[] = [];
  for (const user of users) {
    const login = mappedLogin(context, user.login);
    if (login) result.push(login);
    else noteUnmapped(context, user.login, where);
  }
  return [...new Set(result)];
}

export function noteExisting(context: Context, input: RecordTarget): void {
  context.report.tallies[input.type].existing += 1;
  const key = ledgerKey(input.type, input.sourceId);
  const entry = context.entries.get(key);
  if (
    entry?.sourceUpdatedAt !== undefined &&
    input.sourceUpdatedAt !== undefined &&
    input.sourceUpdatedAt > entry.sourceUpdatedAt
  ) {
    context.report.changed.push({ type: input.type, id: input.sourceId });
  }
}

export function skip(context: Context, type: ImportSourceType, id: string, reason: string): void {
  context.report.tallies[type].skipped += 1;
  context.report.skipped.push({ type, id, reason });
}

export function fail(context: Context, type: ImportSourceType, id: string, error: unknown): void {
  context.report.tallies[type].failed += 1;
  context.report.failures.push({
    type,
    id,
    message: error instanceof Error ? error.message : String(error),
  });
}

/**
 * Records what this run imported and remembers it for the rest of the run.
 *
 * Reviews and comments get fresh target ids, so a source list that repeated an object (an
 * unstable page boundary, say) would otherwise write it twice even though the ledger would
 * catch it next time. A ledger failure is loud but not fatal to the record that landed.
 */
export async function remember(context: Context, entry: ImportLedgerEntry): Promise<void> {
  try {
    await context.ledger.record(entry);
  } catch (error) {
    // The record landed. A ledger failure means the next run reports it as existing and
    // does not duplicate it, which is still the safe direction; it is reported loudly.
    fail(context, entry.sourceType, entry.sourceId, error);
  }
  context.entries.set(ledgerKey(entry.sourceType, entry.sourceId), entry);
}

/**
 * The target id for an object whose bytes may outlive the run that started them.
 *
 * Releases and assets are derived from the source's own id instead of a random UUID. A run
 * interrupted after writing an asset file must find that same file next time and resume
 * rather than download it again; a random name would make the bytes unreachable. The
 * ledger remains what decides whether a record is written.
 */
export function stableTargetId(kind: "release" | "asset", sourceId: string): string {
  const hex = new Bun.CryptoHasher("sha256").update(`${kind}:${sourceId}`).digest("hex");
  return `import-${kind}-${hex.slice(0, 24)}`;
}

/** The size of a file a previous run left behind, or undefined when there is none. */
export async function fileSize(path: string): Promise<number | undefined> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where an asset is written before it is stored.
 *
 * Deterministic, so an interrupted transfer can be resumed instead of fetched again: the
 * importer has always streamed to a file and then moved on, and with a bucket the move is
 * an upload. The name is a hash because an asset's name is free-form.
 */
export function stagingPath(context: Context, targetReleaseId: string, key: string): string {
  // Beside the assets on the same volume: a large release must not fill /tmp, and the
  // file has to survive the process so the next run can resume the transfer.
  const dir = join(context.repository.assetsDir(targetReleaseId), ".staging");
  mkdirSync(dir, { recursive: true });
  const name = new Bun.CryptoHasher("sha256").update(key).digest("hex");
  return join(dir, name);
}

/**
 * Writes one record or explains why not.
 *
 * `expectedVersion = 0` is the whole of "never overwrite": the store refuses a duplicate,
 * and that refusal is reported as an existing record rather than repaired by replacing it.
 */
export async function importRecord<T extends Versioned>(
  context: Context,
  input: RecordInput<T>,
): Promise<"imported" | "existing" | "skipped"> {
  const key = ledgerKey(input.type, input.sourceId);
  if (context.entries.has(key)) {
    noteExisting(context, input);
    return "existing";
  }

  if (context.dryRun) {
    if (await input.collection.has(input.targetId)) {
      noteExisting(context, input);
      context.report.preserved.push({ type: input.type, id: input.sourceId });
      return "existing";
    }
    context.report.tallies[input.type].imported += 1;
    context.report.wouldCreate.push({
      type: input.type,
      id: input.sourceId,
      label: input.label ?? `${input.type} ${input.sourceId}`,
    });
    return "imported";
  }

  try {
    // The record and its audit entry are one transaction (0038). An imported record is a
    // mutation like any other; the ledger after this is what makes a rerun skip it, not a
    // substitute for the audit log.
    await putWithAuditInput({ store: context.store }, input.collection, input.record, 0, {
      at: context.now(),
      actor: { sub: IMPORT_ACTOR.sub, login: IMPORT_ACTOR.login },
      action: "import.record",
      scope: context.targetKey,
      target: input.label ?? `${context.targetKey} ${input.targetId}`,
      detail: {
        source: context.sourceBase,
        source_type: input.type,
        source_id: input.sourceId,
        target_kind: input.targetKind,
        target_id: input.targetId,
      },
    });
  } catch (error) {
    if (error instanceof ConflictError) {
      noteExisting(context, input);
      context.report.preserved.push({ type: input.type, id: input.sourceId });
      return "existing";
    }
    fail(context, input.type, input.sourceId, error);
    return "skipped";
  }

  await remember(context, {
    sourceBase: context.sourceBase,
    sourceType: input.type,
    sourceId: input.sourceId,
    repository: context.targetKey,
    targetKind: input.targetKind,
    targetId: input.targetId,
    ...(input.targetNumber !== undefined ? { targetNumber: input.targetNumber } : {}),
    ...(input.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: input.sourceUpdatedAt } : {}),
    importedAt: context.now(),
  });

  context.report.tallies[input.type].imported += 1;
  return "imported";
}

/**
 * Move a repository's counter past the numbers an import took.
 *
 * Imported issues, pulls and milestones keep their source numbers so cross-references in
 * bodies stay true. Without this, the next issue created here would reuse a number the
 * source had already used.
 */
export async function advanceCounter(
  repository: RepoStore,
  name: "issue" | "milestone",
  highest: number,
): Promise<void> {
  if (highest <= 0) return;
  const current = await repository.counters.get(name);
  if (current !== undefined && current.next > highest) return;
  await repository.counters.put(
    { id: name, version: current?.version ?? 0, next: highest + 1 },
    current?.version ?? 0,
  );
}
