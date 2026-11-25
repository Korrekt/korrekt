/**
 * The import itself (0068).
 *
 * Order matters: labels and milestones before issues, because issues reference them;
 * issues and pulls before their comments and reviews, because those reference a number.
 * Every write goes through the store's collections — the same seam the REST routes use —
 * so search and the store's own invariants are maintained. Nothing here writes SQL except
 * the ledger, which is the importer's own table.
 *
 * The run is resumable and never destructive. Before each record it asks the ledger, and
 * a target that already exists is left alone and reported.
 */

import { mkdirSync, rmSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";

import {
  gitUrlFrom,
  repositoryBaseFrom,
  type SourceClient,
  type SourceComment,
  type SourceOrganisation,
  type SourceRelease,
  type SourceReleaseAsset,
  type SourceTeam,
  type SourceUser,
} from "./source";
import {
  IMPORT_SOURCE_TYPES,
  ledgerKey,
  type ImportLedger,
  type ImportLedgerEntry,
  type ImportSourceType,
} from "./ledger";
import { importedActor, type AuthorMap } from "./authors";
import { putWithAuditInput } from "../api/v3/helpers";
import { bootstrapDefaultProtection, normaliseTopics } from "../api/v3/repos";
import { labelColour } from "../api/v3/issues";
import { safeName } from "../api/v3/releases";
import { assetKey } from "../store/objects";
import type { FetchFromRemoteInput, RefFetchOutcome } from "../enroute/api/client";
import { EnrouteError } from "../enroute/grpc/status";
import { ConflictError } from "../store/jsonl";
import type {
  Actor,
  CollaboratorRecord,
  Collection,
  CommentRecord,
  GroupRecord,
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
  PullRecord,
  ReleaseAsset,
  ReleaseRecord,
  RepoStore,
  ReviewCommentRecord,
  ReviewRecord,
  RepositoryMeta,
  Store,
  TeamRecord,
  WebhookRecord,
  Versioned,
  Visibility,
} from "../store/types";

/** The synthetic creator of an imported repository: the import is the actor, not a person. */
const IMPORT_ACTOR: Actor = { sub: "import", login: "import", name: "Import" };

/** A repository name both products accept, and Korrekt's own rule. */
const REPOSITORY_NAME = /^[A-Za-z0-9._-]+$/;
const OWNER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const PREFIXES = ["refs/heads/", "refs/tags/"];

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

function emptyTally(): ImportTally {
  return { imported: 0, existing: 0, skipped: 0, failed: 0 };
}

function emptyTallies(): Record<ImportSourceType, ImportTally> {
  return Object.fromEntries(IMPORT_SOURCE_TYPES.map((type) => [type, emptyTally()])) as Record<
    ImportSourceType,
    ImportTally
  >;
}

interface RecordTarget {
  type: ImportSourceType;
  sourceId: string;
  sourceUpdatedAt?: number;
  targetKind: string;
  targetId: string;
  targetNumber?: number;
  /** A human name for the dry run: "issue #12", never used as a key. */
  label?: string;
}

interface RecordInput<T extends Versioned> extends RecordTarget {
  collection: Collection<T>;
  record: T;
}

interface Context {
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

function noteUnmapped(context: Context, login: string, where: string): void {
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
function mappedLogin(context: Context, login: string | undefined): string | undefined {
  if (!login) return undefined;
  return context.authors.get(login.toLowerCase());
}

function actorFor(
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
function mappedLogins(context: Context, users: SourceUser[], where: string): string[] {
  const result: string[] = [];
  for (const user of users) {
    const login = mappedLogin(context, user.login);
    if (login) result.push(login);
    else noteUnmapped(context, user.login, where);
  }
  return [...new Set(result)];
}

function noteExisting(context: Context, input: RecordTarget): void {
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

function skip(context: Context, type: ImportSourceType, id: string, reason: string): void {
  context.report.tallies[type].skipped += 1;
  context.report.skipped.push({ type, id, reason });
}

function fail(context: Context, type: ImportSourceType, id: string, error: unknown): void {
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
async function remember(context: Context, entry: ImportLedgerEntry): Promise<void> {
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
function stableTargetId(kind: "release" | "asset", sourceId: string): string {
  const hex = new Bun.CryptoHasher("sha256").update(`${kind}:${sourceId}`).digest("hex");
  return `import-${kind}-${hex.slice(0, 24)}`;
}

/** The size of a file a previous run left behind, or undefined when there is none. */
async function fileSize(path: string): Promise<number | undefined> {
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
function stagingPath(context: Context, targetReleaseId: string, key: string): string {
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
async function importRecord<T extends Versioned>(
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
async function advanceCounter(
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

function repositoryMeta(
  targetKey: string,
  source: {
    description: string;
    homepage: string;
    topics: string[];
    private: boolean;
    visibility?: Visibility;
    archived: boolean;
    defaultBranch: string;
    createdAt?: number;
    updatedAt?: number;
  },
  now: number,
): RepositoryMeta {
  return {
    id: targetKey,
    key: targetKey,
    description: source.description,
    ...(source.homepage ? { homepage: source.homepage } : {}),
    ...(source.topics.length > 0 ? { topics: source.topics } : {}),
    // A source that names its rung is believed; one that predates the ladder sent only
    // `private`, and "private" is the rung that grants the fewest people access — an
    // import must not widen what the source kept shut.
    visibility: source.visibility ?? (source.private ? "private" : "public"),
    private: (source.visibility ?? (source.private ? "private" : "public")) !== "public",
    archived: source.archived,
    defaultBranch: source.defaultBranch.replace(/^refs\/heads\//, "") || "main",
    createdAt: source.createdAt ?? now,
    updatedAt: source.updatedAt ?? source.createdAt ?? now,
    createdBy: IMPORT_ACTOR,
    version: 1,
  };
}

async function importRepository(
  context: Context,
  enroute: ImportEnroute,
  source: Awaited<ReturnType<SourceClient["repository"]>>,
): Promise<void> {
  const existing = await context.store.repositories.get(context.targetKey);
  if (existing) {
    context.report.repository = "exists";
    const ours =
      existing.createdBy.sub === IMPORT_ACTOR.sub &&
      existing.createdBy.login === IMPORT_ACTOR.login;
    if (ours) {
      // Repair the two writes a crash can leave behind: a ledger row that never landed
      // and the default protection. Neither is news, so neither is reported as created.
      if (!context.entries.has(ledgerKey("repository", source.fullName))) {
        try {
          await context.ledger.record({
            sourceBase: context.sourceBase,
            sourceType: "repository",
            sourceId: source.fullName,
            repository: context.targetKey,
            targetKind: "repository",
            targetId: context.targetKey,
            importedAt: context.now(),
          });
        } catch (error) {
          fail(context, "repository", source.fullName, error);
        }
      }
      try {
        await bootstrapDefaultProtection(
          { store: context.store },
          context.targetKey,
          existing.defaultBranch,
        );
      } catch (error) {
        fail(context, "repository", source.fullName, error);
      }
    }
    return;
  }

  // Topics are normalised to GitHub's rules here, the same way `PUT /topics` does. A
  // source topic the API would refuse is dropped with a note rather than failing an
  // otherwise complete repository import.
  const topics = normaliseTopics(source.topics);
  if (topics === null) {
    context.report.notes.push(
      "the source's topics did not fit Korrekt's topic rules and were not imported",
    );
  }

  if (context.dryRun) {
    context.report.repository = "would-create";
    return;
  }

  const defaultBranch = source.defaultBranch.replace(/^refs\/heads\//, "") || "main";
  try {
    await enroute.createRepository({
      key: context.targetKey,
      defaultBranch: `refs/heads/${defaultBranch}`,
    });
  } catch (error) {
    // A crash between Enroute's create and the store's row leaves the repository in
    // Enroute. If it is there, the run continues and writes the metadata it lacks.
    if (!enroute.getRepository || !(await enroute.getRepository(context.targetKey))) throw error;
  }
  await putWithAuditInput(
    { store: context.store },
    context.store.repositories,
    repositoryMeta(context.targetKey, { ...source, topics: topics ?? [] }, context.now()),
    0,
    {
      at: context.now(),
      actor: { sub: IMPORT_ACTOR.sub, login: IMPORT_ACTOR.login },
      action: "import.repository",
      scope: context.targetKey,
      target: context.targetKey,
      detail: {
        source: context.sourceBase,
        source_type: "repository",
        source_id: source.fullName,
        target_kind: "repository",
        target_id: context.targetKey,
      },
    },
  );
  context.report.repository = "created";
  // A repository created here gets the same default trunk protection as one created
  // through the API. The source's own rules are not copied; 0068 says so.
  await bootstrapDefaultProtection({ store: context.store }, context.targetKey, defaultBranch);
  try {
    await context.ledger.record({
      sourceBase: context.sourceBase,
      sourceType: "repository",
      sourceId: source.fullName,
      repository: context.targetKey,
      targetKind: "repository",
      targetId: context.targetKey,
      importedAt: context.now(),
    });
  } catch (error) {
    // The repository exists and the Git fetch has not run yet. Aborting here would make
    // the next run see an existing repository with no ledger row and refuse to fetch, so
    // the failure is reported and the run continues to the part that can still work.
    fail(context, "repository", source.fullName, error);
  }
}

async function importGit(
  context: Context,
  enroute: ImportEnroute,
  source: Awaited<ReturnType<SourceClient["repository"]>>,
  gitCredentials: RunImportOptions["gitCredentials"],
): Promise<void> {
  if (context.dryRun) return;
  // A repository this deployment created for the import is the only one whose refs may be
  // moved. Fetching into a repository that was already here would make an import into
  // somebody's existing project capable of rewinding its branches; that is a mirror's
  // behaviour (D44), not an import's.
  const existing = await context.store.repositories.get(context.targetKey);
  const createdByImport =
    context.report.repository === "created" ||
    context.entries.has(ledgerKey("repository", source.fullName)) ||
    (existing?.createdBy.sub === IMPORT_ACTOR.sub &&
      existing.createdBy.login === IMPORT_ACTOR.login);
  if (!createdByImport) {
    skip(
      context,
      "repository",
      source.fullName,
      "the target repository already existed and was not created by an import; its Git refs were left untouched",
    );
    return;
  }
  // A completed fetch is recorded, so a rerun does not rewind branches somebody has
  // pushed since. A failed fetch is not recorded, so the next run retries it.
  if (context.entries.has(ledgerKey("refs", source.fullName))) {
    context.report.notes.push(
      "Git refs were imported by an earlier run and were not fetched again; use a mirror (0048) to keep refs current",
    );
    return;
  }
  if (!enroute.fetchFromRemote) {
    fail(context, "repository", source.fullName, "this Enroute client cannot fetch from a remote");
    return;
  }
  try {
    const outcomes = await enroute.fetchFromRemote({
      key: context.targetKey,
      upstream: gitUrlFrom(context.sourceApi, source.fullName),
      prefixes: PREFIXES,
      ...(gitCredentials ? { credentials: gitCredentials } : {}),
    });
    context.report.fetch = {
      refs: outcomes.length,
      rejected: outcomes
        .filter((outcome) => outcome.status === "STATUS_REJECTED")
        .map((outcome) => ({ ref: outcome.ref, message: outcome.message ?? "refused" })),
    };
    try {
      await context.ledger.record({
        sourceBase: context.sourceBase,
        sourceType: "refs",
        sourceId: source.fullName,
        repository: context.targetKey,
        targetKind: "refs",
        targetId: context.targetKey,
        importedAt: context.now(),
      });
    } catch (error) {
      fail(context, "refs", source.fullName, error);
    }
  } catch (error) {
    // A refused credential is the one fetch failure with a next step the operator may not
    // know: GitHub accepts any username with a token, a Forgejo instance may not.
    const hint =
      error instanceof EnrouteError && (error.code === 7 || error.code === 16)
        ? `${error.message} — if this is a Forgejo token, retry with --git-user <login>`
        : error;
    fail(context, "repository", source.fullName, hint);
  }
}

function plannedAsset(
  targetReleaseId: string,
  asset: SourceReleaseAsset,
  now: number,
): ReleaseAsset {
  const id = stableTargetId("asset", asset.id);
  const name = safeName(asset.name) || id;
  return {
    id,
    name,
    // The source's size is a plan only; the bytes are measured after they land.
    size: asset.size ?? 0,
    contentType: asset.contentType ?? "application/octet-stream",
    path: `${targetReleaseId}/${id}-${name}`,
    downloadCount: asset.downloadCount ?? 0,
    createdAt: asset.createdAt ?? now,
  };
}

interface PreparedAsset {
  source: SourceReleaseAsset;
  record: ReleaseAsset;
}

/**
 * Puts one asset's bytes where the release API serves them and describes the record.
 *
 * A failure is reported against the asset and returns undefined: one forbidden or missing
 * file must not stop the release, which still imports with whatever did land.
 */
async function prepareAsset(
  context: Context,
  source: SourceClient,
  targetReleaseId: string,
  asset: SourceReleaseAsset,
): Promise<PreparedAsset | undefined> {
  const planned = plannedAsset(targetReleaseId, asset, context.now());
  const key = assetKey(context.repository.key, targetReleaseId, `${planned.id}-${planned.name}`);
  let size = (await context.repository.objects.head(key))?.size;
  if (size !== undefined && asset.size !== undefined && size !== asset.size) {
    // Trusting an object of the wrong length would import a truncated transfer as if it
    // were the asset. The source's size is not authoritative, but a disagreement is a
    // reason to fetch again rather than to keep guessing.
    context.report.notes.push(
      `asset "${asset.name}" left by an earlier run is ${size} bytes, not the source's ${asset.size}; fetching it again`,
    );
    size = undefined;
  }
  let contentType = planned.contentType;

  if (size === undefined) {
    // The download writes locally first, because the importer has always streamed to a
    // file and the object store takes a file without loading it into memory.
    const staging = stagingPath(context, targetReleaseId, key);
    const staged = await fileSize(staging);
    if (staged !== undefined && asset.size !== undefined && staged === asset.size) {
      // An interrupted transfer left complete bytes; storing them is the resume, and the
      // size agreeing with the source is what makes them trustworthy.
      await context.repository.objects.putFile(key, staging, contentType);
      size = staged;
      rmSync(staging, { force: true });
      context.report.notes.push(
        `asset "${asset.name}" resumed from bytes an earlier run left behind`,
      );
    } else {
      try {
        const written = await source.downloadAsset(asset, staging);
        await context.repository.objects.putFile(key, staging, written.contentType || contentType);
        size = written.size;
        contentType = written.contentType || contentType;
        rmSync(staging, { force: true });
      } catch (error) {
        // The staging file stays: the next run can resume the transfer.
        fail(context, "asset", asset.id, error);
        return undefined;
      }
    }
  } else {
    context.report.notes.push(`asset "${asset.name}" resumed from the object already stored`);
  }

  if (asset.size !== undefined && asset.size !== size) {
    context.report.notes.push(
      `asset "${asset.name}" is ${size} bytes here, but the source said ${asset.size}`,
    );
  }
  return { source: asset, record: { ...planned, size, contentType } };
}

async function recordAssetLedger(
  context: Context,
  asset: SourceReleaseAsset,
  targetId: string,
): Promise<void> {
  await remember(context, {
    sourceBase: context.sourceBase,
    sourceType: "asset",
    sourceId: asset.id,
    repository: context.targetKey,
    targetKind: "asset",
    targetId,
    ...(asset.createdAt !== undefined ? { sourceUpdatedAt: asset.createdAt } : {}),
    importedAt: context.now(),
  });
}

function isImportedRelease(release: ReleaseRecord): boolean {
  return release.author.sub.startsWith("import:");
}

function releaseRecord(
  context: Context,
  release: SourceRelease,
  author: Actor,
  targetId: string,
  defaultBranch: string,
  assets: ReleaseAsset[],
): ReleaseRecord {
  return {
    id: targetId,
    version: 1,
    tagName: release.tagName,
    name: release.name || release.tagName,
    body: release.body,
    draft: release.draft,
    prerelease: release.prerelease,
    target: release.targetCommitish || defaultBranch,
    author,
    createdAt: release.createdAt ?? context.now(),
    // A draft has not been published; carrying a publish time for one would make it look
    // published to every reader that asks.
    ...(release.draft ? {} : { publishedAt: release.publishedAt ?? release.createdAt }),
    assets,
  };
}

/**
 * Finishes an asset the source had but an earlier run did not manage to store.
 *
 * This is the one place import writes to a release it wrote before. It appends a file the
 * same run was meant to carry, under the id derived from the source asset, and never
 * touches an existing asset or a release somebody here edited. A release that changed at
 * the source is left exactly as imported (rule 1: the copy is taken once).
 */
async function repairReleaseAssets(
  context: Context,
  source: SourceClient,
  release: SourceRelease,
  entry: ImportLedgerEntry | undefined,
  stored: ReleaseRecord,
  targetId: string,
): Promise<void> {
  const where = `release ${release.tagName || release.id}`;
  const pending: SourceReleaseAsset[] = [];

  for (const asset of release.assets) {
    const assetId = stableTargetId("asset", asset.id);
    const name = safeName(asset.name) || assetId;
    if (context.entries.has(ledgerKey("asset", asset.id))) {
      if (
        !context.dryRun &&
        (await context.repository.objects.head(
          assetKey(context.repository.key, targetId, `${assetId}-${name}`),
        )) === undefined
      ) {
        context.report.notes.push(
          `asset "${asset.name}" on ${where} is in the ledger but its file is missing on disk`,
        );
      }
      noteExisting(context, {
        type: "asset",
        sourceId: asset.id,
        targetKind: "asset",
        targetId: assetId,
      });
      continue;
    }

    if (!stored.assets.some((candidate) => candidate.id === assetId)) {
      pending.push(asset);
      continue;
    }

    // The record was written before the ledger row (a crash between the two). The bytes
    // should be on disk; if they are not, this fetches them under the same id.
    if (context.dryRun) {
      context.report.tallies.asset.existing += 1;
      continue;
    }
    const prepared = await prepareAsset(context, source, targetId, asset);
    if (!prepared) continue;
    await recordAssetLedger(context, asset, assetId);
    context.report.tallies.asset.existing += 1;
  }

  if (pending.length === 0) return;

  const changed =
    entry?.sourceUpdatedAt !== undefined &&
    release.updatedAt !== undefined &&
    release.updatedAt > entry.sourceUpdatedAt;
  if (changed) {
    for (const asset of pending) {
      skip(
        context,
        "asset",
        asset.id,
        `${where} changed at the source since it was imported, so its new asset was not fetched`,
      );
    }
    return;
  }

  if (!isImportedRelease(stored)) {
    context.report.notes.push(
      `${where} was here before the import; its ${pending.length} asset(s) were not fetched`,
    );
    return;
  }

  if (context.dryRun) {
    for (const asset of pending) {
      context.report.tallies.asset.imported += 1;
      context.report.wouldCreate.push({
        type: "asset",
        id: asset.id,
        label: `asset "${asset.name}" on ${where}`,
      });
    }
    return;
  }

  const prepared: PreparedAsset[] = [];
  for (const asset of pending) {
    const next = await prepareAsset(context, source, targetId, asset);
    if (next) prepared.push(next);
  }
  if (prepared.length === 0) return;

  const updated: ReleaseRecord = {
    ...stored,
    assets: [...stored.assets, ...prepared.map((asset) => asset.record)],
    version: stored.version + 1,
  };
  try {
    await putWithAuditInput(
      { store: context.store },
      context.repository.releases,
      updated,
      stored.version,
      {
        at: context.now(),
        actor: { sub: IMPORT_ACTOR.sub, login: IMPORT_ACTOR.login },
        action: "import.record",
        scope: context.targetKey,
        target: `${where} asset`,
        detail: {
          source: context.sourceBase,
          source_type: "release",
          source_id: release.id,
          target_kind: "release",
          target_id: targetId,
        },
      },
    );
  } catch (error) {
    if (error instanceof ConflictError) {
      context.report.notes.push(
        `${where} changed here while its missing assets were being added; they were left on disk`,
      );
      return;
    }
    fail(context, "release", release.id, error);
    return;
  }
  for (const asset of prepared) {
    await recordAssetLedger(context, asset.source, asset.record.id);
    context.report.tallies.asset.imported += 1;
  }
}

async function importReleases(
  context: Context,
  source: SourceClient,
  defaultBranch: string,
): Promise<void> {
  for (const release of await source.releases()) {
    const where = `release ${release.tagName || release.id}`;
    const entry = context.entries.get(ledgerKey("release", release.id));
    const targetId = entry?.targetId ?? stableTargetId("release", release.id);
    const stored = await context.repository.releases.get(targetId);

    if (entry || stored) {
      noteExisting(context, {
        type: "release",
        sourceId: release.id,
        ...(release.updatedAt !== undefined ? { sourceUpdatedAt: release.updatedAt } : {}),
        targetKind: "release",
        targetId,
      });
      if (!stored) {
        context.report.notes.push(
          `${where} is in the ledger but not in the store; its assets were left alone`,
        );
        continue;
      }
      if (!entry) context.report.preserved.push({ type: "release", id: release.id });
      await repairReleaseAssets(context, source, release, entry, stored, targetId);
      continue;
    }

    if (release.createdAt === undefined) {
      skip(context, "release", release.id, "the source release has no creation time");
      continue;
    }
    const author = actorFor(context, release.author, where);
    if (!author.ok) {
      skip(context, "release", release.id, author.reason);
      if (release.assets.length > 0) {
        context.report.notes.push(
          `${where} was not imported; its ${release.assets.length} asset(s) were not fetched`,
        );
      }
      continue;
    }

    const assets: ReleaseAsset[] = [];
    const prepared: PreparedAsset[] = [];
    for (const asset of release.assets) {
      if (context.entries.has(ledgerKey("asset", asset.id))) {
        noteExisting(context, {
          type: "asset",
          sourceId: asset.id,
          targetKind: "asset",
          targetId: stableTargetId("asset", asset.id),
        });
        continue;
      }
      if (context.dryRun) {
        assets.push(plannedAsset(targetId, asset, context.now()));
        context.report.tallies.asset.imported += 1;
        context.report.wouldCreate.push({
          type: "asset",
          id: asset.id,
          label: `asset "${asset.name}" on ${where}`,
        });
        continue;
      }
      const next = await prepareAsset(context, source, targetId, asset);
      if (!next) continue;
      assets.push(next.record);
      prepared.push(next);
    }

    const outcome = await importRecord(context, {
      type: "release",
      sourceId: release.id,
      ...(release.updatedAt !== undefined ? { sourceUpdatedAt: release.updatedAt } : {}),
      targetKind: "release",
      targetId,
      label: where,
      collection: context.repository.releases,
      record: releaseRecord(context, release, author.actor, targetId, defaultBranch, assets),
    });

    if (outcome === "imported") {
      for (const asset of prepared) {
        await recordAssetLedger(context, asset.source, asset.record.id);
        context.report.tallies.asset.imported += 1;
      }
    } else if (prepared.length > 0) {
      context.report.notes.push(
        `${prepared.length} asset file(s) of ${where} were downloaded but the release was not written; they were left on disk unused`,
      );
    }
  }
}

async function importLabels(context: Context, source: SourceClient): Promise<void> {
  for (const label of await source.labels()) {
    const record: LabelRecord = {
      id: label.name,
      version: 1,
      name: label.name,
      color: labelColour(label.color),
      description: label.description,
    };
    await importRecord(context, {
      type: "label",
      sourceId: label.id,
      targetKind: "label",
      targetId: label.name,
      label: `label "${label.name}"`,
      collection: context.repository.labels,
      record,
    });
  }
}

async function importMilestones(context: Context, source: SourceClient): Promise<void> {
  let highest = 0;
  for (const milestone of await source.milestones()) {
    highest = Math.max(highest, milestone.number);
    // A record already in the ledger is not re-attributed and does not report its author
    // again: the second run should be quiet about what the first one settled.
    const known = context.entries.has(ledgerKey("milestone", milestone.id));
    const editor = known
      ? undefined
      : actorFor(context, milestone.creator, `milestone "${milestone.title}"`);
    const record: MilestoneRecord = {
      id: String(milestone.number),
      version: 1,
      number: milestone.number,
      title: milestone.title,
      description: milestone.description,
      state: milestone.state,
      ...(milestone.dueOn !== undefined ? { dueOn: milestone.dueOn } : {}),
      createdAt: milestone.createdAt ?? context.now(),
      updatedAt: milestone.updatedAt ?? milestone.createdAt ?? context.now(),
      ...(editor?.ok ? { creator: editor.actor } : {}),
    };
    await importRecord(context, {
      type: "milestone",
      sourceId: milestone.id,
      ...(milestone.updatedAt !== undefined ? { sourceUpdatedAt: milestone.updatedAt } : {}),
      targetKind: "milestone",
      targetId: record.id,
      targetNumber: milestone.number,
      label: `milestone "${milestone.title}"`,
      collection: context.repository.milestones,
      record,
    });
  }
  if (!context.dryRun) await advanceCounter(context.repository, "milestone", highest);
}

/**
 * Comments on an issue or a pull. The source keeps both in one list; Korrekt records
 * which subject the number belongs to, because the two namespaces share a number.
 */
async function importComments(
  context: Context,
  source: SourceClient,
  subjectType: "issue" | "pull",
  number: number,
  comments: SourceComment[],
): Promise<void> {
  for (const comment of comments) {
    if (context.entries.has(ledgerKey("comment", comment.id))) {
      noteExisting(context, {
        type: "comment",
        sourceId: comment.id,
        ...(comment.updatedAt !== undefined ? { sourceUpdatedAt: comment.updatedAt } : {}),
        targetKind: "comment",
        targetId: "",
        targetNumber: number,
      });
      continue;
    }
    const where = `comment ${comment.id} on ${subjectType} #${number}`;
    if (comment.createdAt === undefined) {
      skip(context, "comment", comment.id, "the source comment has no creation time");
      continue;
    }
    const author = actorFor(context, comment.author, where);
    if (!author.ok) {
      skip(context, "comment", comment.id, author.reason);
      continue;
    }
    const record: CommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      subjectType,
      subjectNumber: number,
      author: author.actor,
      body: comment.body,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt ?? comment.createdAt,
    };
    await importRecord(context, {
      type: "comment",
      sourceId: comment.id,
      ...(comment.updatedAt !== undefined ? { sourceUpdatedAt: comment.updatedAt } : {}),
      targetKind: "comment",
      targetId: record.id,
      targetNumber: number,
      label: `${where}`,
      collection: context.repository.comments,
      record,
    });
  }
}

async function importIssues(context: Context, source: SourceClient): Promise<number> {
  let highest = 0;
  for (const issue of await source.issues()) {
    highest = Math.max(highest, issue.number);
    const comments = await source.comments(issue.number);
    const known = context.entries.has(ledgerKey("issue", issue.id));
    const where = `issue #${issue.number}`;

    if (!known) {
      if (issue.createdAt === undefined) {
        skip(context, "issue", issue.id, "the source issue has no creation time");
        continue;
      }
      const author = actorFor(context, issue.author, where);
      if (!author.ok) {
        skip(context, "issue", issue.id, author.reason);
        continue;
      }
      const carried = comments.filter((comment) =>
        mappedLogin(context, comment.author?.login),
      ).length;
      const record: IssueRecord = {
        id: String(issue.number),
        version: 1,
        number: issue.number,
        title: issue.title,
        body: issue.body,
        state: issue.state,
        locked: false,
        author: author.actor,
        assignees: mappedLogins(context, issue.assignees, `assignee on issue #${issue.number}`),
        labels: issue.labels,
        ...(issue.milestone !== undefined ? { milestone: issue.milestone } : {}),
        commentCount: carried,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt ?? issue.createdAt,
        ...(issue.closedAt !== undefined ? { closedAt: issue.closedAt } : {}),
      };
      const outcome = await importRecord(context, {
        type: "issue",
        sourceId: issue.id,
        ...(issue.updatedAt !== undefined ? { sourceUpdatedAt: issue.updatedAt } : {}),
        targetKind: "issue",
        targetId: record.id,
        targetNumber: issue.number,
        label: `issue #${issue.number}`,
        collection: context.repository.issues,
        record,
      });
      if (outcome === "imported") context.safeIssues.add(issue.number);
    } else {
      noteExisting(context, {
        type: "issue",
        sourceId: issue.id,
        ...(issue.updatedAt !== undefined ? { sourceUpdatedAt: issue.updatedAt } : {}),
        targetKind: "issue",
        targetId: String(issue.number),
      });
      context.safeIssues.add(issue.number);
    }

    const safe = context.safeIssues.has(issue.number);
    const present =
      safe && (context.dryRun || (await context.repository.issues.has(String(issue.number))));
    if (present) {
      await importComments(context, source, "issue", issue.number, comments);
    } else if (comments.length > 0) {
      context.report.notes.push(
        `issue #${issue.number} was not imported by this run; its ${comments.length} comment(s) were left alone`,
      );
    }
  }
  return highest;
}

function pullState(pull: { merged: boolean; state: "open" | "closed" }): PullRecord["state"] {
  return pull.merged ? "merged" : pull.state;
}

async function importPulls(
  context: Context,
  source: SourceClient,
  sourceFullName: string,
): Promise<number> {
  let highest = 0;
  for (const pull of await source.pulls()) {
    highest = Math.max(highest, pull.number);
    const where = `pull #${pull.number}`;
    const known = context.entries.has(ledgerKey("pull", pull.id));

    if (!known) {
      if (pull.createdAt === undefined) {
        skip(context, "pull", pull.id, "the source pull has no creation time");
        continue;
      }
      if (!pull.headRef || !pull.headSha || !pull.baseRef || !pull.baseSha) {
        skip(context, "pull", pull.id, "the source pull does not name a head and base commit");
        continue;
      }
      const author = actorFor(context, pull.author, where);
      if (!author.ok) {
        skip(context, "pull", pull.id, author.reason);
        continue;
      }
      const mergedLogin = mappedLogin(context, pull.mergedBy?.login);
      if (pull.mergedBy && !mergedLogin) {
        noteUnmapped(context, pull.mergedBy.login, `merger of pull #${pull.number}`);
      }
      const mergedBy =
        pull.mergedBy && mergedLogin
          ? importedActor(context.sourceBase, pull.mergedBy.login, mergedLogin)
          : undefined;
      const record: PullRecord = {
        id: String(pull.number),
        version: 1,
        number: pull.number,
        title: pull.title,
        body: pull.body,
        state: pullState(pull),
        draft: pull.draft,
        author: author.actor,
        headRef: pull.headRef,
        headSha: pull.headSha,
        ...(pull.headRepo && pull.headRepo !== sourceFullName ? { headRepo: pull.headRepo } : {}),
        baseRef: pull.baseRef,
        baseSha: pull.baseSha,
        labels: pull.labels,
        assignees: mappedLogins(context, pull.assignees, `assignee on pull #${pull.number}`),
        requestedReviewers: mappedLogins(
          context,
          pull.requestedReviewers,
          `reviewer on pull #${pull.number}`,
        ),
        ...(pull.milestone !== undefined ? { milestone: pull.milestone } : {}),
        ...(mergedBy ? { mergedBy } : {}),
        ...(pull.mergedAt !== undefined ? { mergedAt: pull.mergedAt } : {}),
        ...(pull.mergeCommit ? { mergeCommit: pull.mergeCommit } : {}),
        ...(pull.closedAt !== undefined ? { closedAt: pull.closedAt } : {}),
        createdAt: pull.createdAt,
        updatedAt: pull.updatedAt ?? pull.createdAt,
      };
      const outcome = await importRecord(context, {
        type: "pull",
        sourceId: pull.id,
        ...(pull.updatedAt !== undefined ? { sourceUpdatedAt: pull.updatedAt } : {}),
        targetKind: "pull",
        targetId: record.id,
        targetNumber: pull.number,
        label: `pull #${pull.number}`,
        collection: context.repository.pulls,
        record,
      });
      if (outcome === "imported") context.safePulls.add(pull.number);
    } else {
      noteExisting(context, {
        type: "pull",
        sourceId: pull.id,
        ...(pull.updatedAt !== undefined ? { sourceUpdatedAt: pull.updatedAt } : {}),
        targetKind: "pull",
        targetId: String(pull.number),
      });
      context.safePulls.add(pull.number);
    }

    const safe = context.safePulls.has(pull.number);
    const targetExists =
      safe && (context.dryRun || (await context.repository.pulls.has(String(pull.number))));
    if (!targetExists) {
      context.report.notes.push(
        `pull #${pull.number} was not imported by this run; its comments and reviews were not read`,
      );
      continue;
    }

    const comments = await source.comments(pull.number);
    await importComments(context, source, "pull", pull.number, comments);

    const reviews = await source.reviews(pull.number);
    const reviewTargets = new Map<string, string>();
    for (const review of reviews) {
      const entry = context.entries.get(ledgerKey("review", review.id));
      if (entry) {
        reviewTargets.set(review.id, entry.targetId);
        noteExisting(context, {
          type: "review",
          sourceId: review.id,
          ...(review.submittedAt !== undefined ? { sourceUpdatedAt: review.submittedAt } : {}),
          targetKind: "review",
          targetId: entry.targetId,
        });
        continue;
      }

      if (review.submittedAt === undefined) {
        skip(context, "review", review.id, "the source review has no submission time");
        continue;
      }
      const author = actorFor(
        context,
        review.author,
        `review ${review.id} on pull #${pull.number}`,
      );
      if (!author.ok) {
        skip(context, "review", review.id, author.reason);
        continue;
      }

      const record: ReviewRecord = {
        id: crypto.randomUUID(),
        version: 1,
        pullNumber: pull.number,
        author: author.actor,
        state: review.state,
        body: review.body,
        // An absent commit id means "the source did not say which head this saw". The
        // empty string never matches a head, so an approval cannot become current by
        // accident; it is stale by construction rather than guessed current.
        commitId: review.commitId ?? "",
        submittedAt: review.submittedAt,
      };
      const outcome = await importRecord(context, {
        type: "review",
        sourceId: review.id,
        ...(review.submittedAt !== undefined ? { sourceUpdatedAt: review.submittedAt } : {}),
        targetKind: "review",
        targetId: record.id,
        targetNumber: pull.number,
        label: `review ${review.id} on pull #${pull.number}`,
        collection: context.repository.reviews,
        record,
      });
      if (outcome === "imported") reviewTargets.set(review.id, record.id);
    }

    const reviewComments = await source.reviewComments(
      pull.number,
      reviews.map((review) => review.id),
    );
    for (const comment of reviewComments) {
      if (context.entries.has(ledgerKey("review-comment", comment.id))) {
        noteExisting(context, {
          type: "review-comment",
          sourceId: comment.id,
          targetKind: "review-comment",
          targetId: "",
          targetNumber: pull.number,
        });
        continue;
      }
      const targetReview = comment.reviewId ? reviewTargets.get(comment.reviewId) : undefined;
      if (comment.createdAt === undefined) {
        skip(context, "review-comment", comment.id, "the source comment has no creation time");
        continue;
      }
      const author = actorFor(
        context,
        comment.author,
        `review comment ${comment.id} on pull #${pull.number}`,
      );
      if (!author.ok) {
        skip(context, "review-comment", comment.id, author.reason);
        continue;
      }
      const replyEntry = comment.inReplyToId
        ? context.entries.get(ledgerKey("review-comment", comment.inReplyToId))
        : undefined;
      const record: ReviewCommentRecord = {
        id: crypto.randomUUID(),
        version: 1,
        pullNumber: pull.number,
        ...(targetReview ? { reviewId: targetReview } : {}),
        author: author.actor,
        path: comment.path,
        ...(comment.line !== undefined ? { line: comment.line } : {}),
        ...(comment.side ? { side: comment.side } : {}),
        body: comment.body,
        ...(replyEntry ? { inReplyTo: replyEntry.targetId } : {}),
        createdAt: comment.createdAt,
      };
      await importRecord(context, {
        type: "review-comment",
        sourceId: comment.id,
        ...(comment.createdAt !== undefined ? { sourceUpdatedAt: comment.createdAt } : {}),
        targetKind: "review-comment",
        targetId: record.id,
        targetNumber: pull.number,
        label: `review comment ${comment.id} on pull #${pull.number}`,
        collection: context.repository.reviewComments,
        record,
      });
    }
  }
  return highest;
}

/**
 * The events this forge emits. A source hook restricted to events Korrekt never sends is
 * reported rather than imported as a hook that will never fire.
 */
const SUPPORTED_HOOK_EVENTS = new Set([
  "push",
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "release",
  "repository",
  "*",
]);

/** A stable numeric hook id: the source's id is not a number this forge can reuse. */
function hookIdFor(sourceId: string): string {
  return String(
    Number.parseInt(
      new Bun.CryptoHasher("sha256").update(`hook:${sourceId}`).digest("hex").slice(0, 8),
      16,
    ) % 2_000_000_000,
  );
}

/**
 * Creates the owning group from the source organisation (0068).
 *
 * The group is Korrekt-managed: the import is what knows the roster, and the deployment's
 * IdP may never have heard of the source's groups. Admins are the source's owners where it
 * names them, plus `--owner-admin`; without one the group is not created, because a group
 * nobody can administer is worse than the refusal it replaces.
 */
async function importOwnerGroup(
  context: Context,
  source: SourceClient,
  options: { ownerAdmin?: string },
): Promise<void> {
  const owner = context.targetKey.split("/")[0] as string;
  const org = await source.organisation();
  if (!org) {
    throw new Error(
      `--create-owner was given, but the source owner "${owner}" is not an organisation. Create the account or group first.`,
    );
  }
  const members = mappedLogins(
    context,
    org.members.map((login) => ({ login })),
    `group "${owner}" membership`,
  );
  const admins = [
    ...new Set(
      [
        ...org.admins.map((login) => mappedLogin(context, login)),
        (options.ownerAdmin ?? "").trim() || undefined,
      ].filter((login): login is string => login !== undefined && login !== ""),
    ),
  ].sort();
  if (admins.length === 0) {
    throw new Error(
      "the source did not name an owner this deployment can map; pass --owner-admin <login> so the created group has an administrator",
    );
  }
  const record: GroupRecord = {
    id: owner,
    key: owner,
    version: 1,
    name: org.name || owner,
    description: org.description,
    membershipSource: "korrekt",
    members: [...new Set([...members, ...admins])].sort(),
    admins,
    createdAt: context.now(),
    createdBy: IMPORT_ACTOR,
  };
  await importRecord(context, {
    type: "organisation",
    sourceId: org.key,
    targetKind: "group",
    targetId: owner,
    label: `group "${owner}"`,
    collection: context.store.groups,
    record,
  });
}

/** Teams of the same group that can use the imported repository, with their grants. */
async function importTeams(context: Context, source: SourceClient): Promise<void> {
  const owner = context.targetKey.split("/")[0] as string;
  if (!(await context.store.groups.get(owner))) return;
  for (const team of await source.teams()) {
    const slug = team.slug.toLowerCase();
    const record: TeamRecord = {
      id: `${owner}/${slug}`,
      version: 1,
      group: owner,
      slug,
      name: team.name || slug,
      description: team.description,
      members: mappedLogins(
        context,
        team.members.map((login) => ({ login })),
        `team "${slug}" membership`,
      ),
      maintainers: mappedLogins(
        context,
        team.maintainers.map((login) => ({ login })),
        `team "${slug}" maintainers`,
      ),
      // The grant is for the repository this run imports; a source team may use others
      // that are not imported here, and inventing grants for them would be a guess.
      repositories: [{ repo: context.targetKey, permission: team.permission }],
      createdAt: context.now(),
      updatedAt: context.now(),
    };
    await importRecord(context, {
      type: "team",
      sourceId: team.id,
      targetKind: "team",
      targetId: record.id,
      label: `team "${slug}"`,
      collection: context.store.teams,
      record,
    });
  }
}

/** Per-user grants, mapped through the same author map as every other person. */
async function importCollaborators(context: Context, source: SourceClient): Promise<void> {
  let collaborators;
  try {
    collaborators = await source.collaborators();
  } catch (error) {
    // A repository read token often cannot see collaborators; that is not a reason to
    // lose the rest of the repository. The report says what did not arrive.
    context.report.notes.push(
      `collaborators were not imported: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  for (const collaborator of collaborators) {
    const login = mappedLogin(context, collaborator.login);
    if (!login) {
      noteUnmapped(context, collaborator.login, `collaborator on ${context.targetKey}`);
      skip(context, "collaborator", collaborator.login, "the source login has no entry in --users");
      continue;
    }
    const record: CollaboratorRecord = {
      id: `${context.targetKey}:${login}`,
      version: 1,
      repo: context.targetKey,
      login,
      permission: collaborator.permission,
      createdAt: context.now(),
      updatedAt: context.now(),
    };
    await importRecord(context, {
      type: "collaborator",
      sourceId: collaborator.login,
      targetKind: "collaborator",
      targetId: record.id,
      label: `collaborator "${login}" (${collaborator.permission})`,
      collection: context.store.collaborators,
      record,
    });
  }
}

/**
 * Repository hooks, without their secrets.
 *
 * Neither product returns a hook's secret, so what lands here is unverified until the
 * receiver's secret is set. That is said in the report rather than in a log line: a hook
 * whose deliveries fail every signature check looks like a broken forge otherwise.
 */
async function importHooks(context: Context, source: SourceClient): Promise<void> {
  let hooks;
  try {
    hooks = await source.hooks();
  } catch (error) {
    context.report.notes.push(
      `webhooks were not imported: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  for (const hook of hooks) {
    const events = [...new Set(hook.events)].filter((event) => SUPPORTED_HOOK_EVENTS.has(event));
    if (events.length === 0) {
      skip(
        context,
        "webhook",
        hook.id,
        `it listens only for events this forge does not emit (${hook.events.join(", ") || "none"})`,
      );
      continue;
    }
    const existing = (await context.repository.webhooks.list()).find(
      (candidate) => candidate.url === hook.url,
    );
    if (existing && !context.entries.has(ledgerKey("webhook", hook.id))) {
      context.report.tallies.webhook.existing += 1;
      context.report.preserved.push({ type: "webhook", id: hook.id });
      continue;
    }
    const record: WebhookRecord = {
      id: hookIdFor(hook.id),
      version: 1,
      url: hook.url,
      events,
      active: hook.active,
      // Empty means "unsigned", which is exactly what a hook whose secret cannot be read
      // is; the receiver's secret has to be set here.
      secretCiphertext: "",
      createdAt: context.now(),
      updatedAt: context.now(),
    };
    const outcome = await importRecord(context, {
      type: "webhook",
      sourceId: hook.id,
      targetKind: "webhook",
      targetId: record.id,
      label: `webhook ${hook.url}`,
      collection: context.repository.webhooks,
      record,
    });
    if (outcome === "imported") {
      context.report.notes.push(
        `webhook ${hook.url} was imported without its secret; set it here before the receiver verifies signatures`,
      );
    }
  }
}

export async function runImport(options: RunImportOptions): Promise<ImportReport> {
  const sourceApi = options.source.apiBase;
  const sourceRepository = await options.source.repository();
  if (!sourceRepository.fullName.includes("/")) {
    throw new Error("the source did not name the repository as owner/name");
  }
  const sourceBase = repositoryBaseFrom(sourceApi, sourceRepository.fullName);
  const name = sourceRepository.name || sourceRepository.fullName.split("/")[1] || "";
  if (!REPOSITORY_NAME.test(name)) {
    throw new Error(`the source repository name "${name}" is not a valid Korrekt repository name`);
  }
  const owner = options.owner?.trim() || sourceRepository.owner;
  if (!OWNER_NAME.test(owner)) {
    throw new Error(`--owner "${owner}" is not a valid Korrekt owner`);
  }

  const targetKey = `${owner}/${name}`;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const dryRun = options.dryRun === true;
  const entries = await options.ledger.entries(sourceBase);

  const report: ImportReport = {
    dryRun,
    sourceApi,
    sourceRepository: sourceRepository.fullName,
    targetRepository: targetKey,
    repository: "exists",
    tallies: emptyTallies(),
    unmappedAuthors: [],
    missingAccounts: [],
    skipped: [],
    failures: [],
    changed: [],
    preserved: [],
    notes: [],
    wouldCreate: [],
  };

  const context: Context = {
    sourceBase,
    sourceApi,
    targetKey,
    store: options.store,
    repository: options.store.repo(targetKey),
    ledger: options.ledger,
    entries,
    authors: options.authors,
    report,
    dryRun,
    now,
    unmapped: new Map(),
    safeIssues: new Set(),
    safePulls: new Set(),
  };

  // `--create-owner` is the one write that happens before the repository: the owner has
  // to exist for everything else. A dry run reports it and creates nothing.
  if (options.createOwner) {
    await importOwnerGroup(context, options.source, {
      ...(options.ownerAdmin ? { ownerAdmin: options.ownerAdmin } : {}),
    });
  }

  // The REST route refuses an owner that is neither an account nor a group, because a
  // repository under a name nobody holds is invisible to everyone but a site admin. The
  // CLI has to ask the same question before it writes anything — in a dry run too, so
  // that a typo is caught by the run that promises to change nothing.
  const [ownerAccount, ownerGroup] = await Promise.all([
    options.store.users.get(owner),
    options.store.groups.get(owner),
  ]);
  if (!ownerAccount && !ownerGroup) {
    throw new Error(
      `Korrekt has no account or group named "${owner}". Create it, or pass --owner with an owner that exists; nothing was imported.`,
    );
  }

  const mappedTargets = [...new Set(options.authors.values())].sort((left, right) =>
    left.localeCompare(right),
  );
  for (const login of mappedTargets) {
    if (!(await options.store.users.get(login))) report.missingAccounts.push(login);
  }

  await importRepository(context, options.enroute, sourceRepository);
  await importGit(context, options.enroute, sourceRepository, options.gitCredentials);
  await importLabels(context, options.source);
  await importMilestones(context, options.source);
  const highestIssue = await importIssues(context, options.source);
  const highestPull = await importPulls(context, options.source, sourceRepository.fullName);
  // Releases run last: their assets can be large, and a source that serves the review
  // state but not its releases must not leave the issues half-imported. Tags were
  // fetched above, so a release's target can be resolved here.
  await importReleases(
    context,
    options.source,
    sourceRepository.defaultBranch.replace(/^refs\/heads\//, "") || "main",
  );
  // Access last: these attach to a repository that now exists, and a source that refuses
  // its organisation endpoints must not leave the review state half-imported.
  await importTeams(context, options.source);
  await importCollaborators(context, options.source);
  await importHooks(context, options.source);
  if (!dryRun) {
    await advanceCounter(context.repository, "issue", Math.max(highestIssue, highestPull));
  }

  report.unmappedAuthors = [...context.unmapped.values()].sort((left, right) =>
    left.login.localeCompare(right.login),
  );
  return report;
}
