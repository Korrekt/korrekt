/**
 * The store on rqlite (0007).
 *
 * Every record is a row. The collection names are the `kind` column and a repository
 * key is the `scope`, so two repositories cannot see each other's issues without the
 * query ever needing a join. Records keep their JSON in `doc`, which lets the
 * application keep the shapes in types.ts while the store does the indexing.
 *
 * There is no projection and no writer lock: any replica may serve any request, and
 * compare-and-set in the SQL statement is what makes that safe.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { ConflictError, NotFoundError } from "./jsonl";
import { DiskObjectStore, type ObjectStore } from "./objects";
import { SchemaMismatchError, schemaVersion } from "./migrate";
import { findReferences } from "./links";
import { createTokenRegistry } from "./token-registry";
import { createApiUsageStore } from "./api-usage";
import {
  commentTextIndex,
  issueTextIndex,
  pullTextIndex,
  reviewCommentTextIndex,
  searchIndexedComments,
  searchIssueCandidates,
  type IndexedComment,
  type IssueCandidateInput,
  type ScopeCandidates,
  type TextIndexer,
} from "./search-index";
import { EXPECTED_SCHEMA_VERSION } from "./schema";
import {
  type AsyncCollection,
  type LinkRow,
  type SearchDocument,
  SqlAuditCollection,
  SqlCollection,
} from "./sql-collection";
import type { SqlDriver, SqlStatement, SqlValue } from "./sql";
import type {
  CollaboratorRecord,
  ArtifactRecord,
  AuditRecord,
  AvatarRecord,
  CheckRunRecord,
  ClaimByIdOptions,
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  DeviceCodeRecord,
  BlockRecord,
  FollowRecord,
  GpgKeyRecord,
  SshSigningKeyRecord,
  GroupRecord,
  GroupWebhookDeliveryRecord,
  GroupWebhookRecord,
  IssueLink,
  IssueRecord,
  JobRecord,
  LabelRecord,
  MergeQueueRecord,
  MilestoneRecord,
  NotificationRecord,
  OutboxRecord,
  ProjectCardRecord,
  ProjectRecord,
  ProtectionRecord,
  PullRecord,
  ReleaseRecord,
  ReactionRecord,
  ReviewCommentRecord,
  ReviewRecord,
  RepositoryMeta,
  RevocationRecord,
  RunRecord,
  SessionRecord,
  StarRecord,
  StatusRecord,
  TeamRecord,
  TokenRegistry,
  ApiUsageStore,
  UserRecord,
  Versioned,
  WatchRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "./types";

export type AllocateKind = "issue" | "pull" | "milestone" | "run";

export interface SqlRepoStore {
  readonly key: string;
  readonly objects: ObjectStore;
  readonly issues: AsyncCollection<IssueRecord>;
  readonly comments: AsyncCollection<CommentRecord>;
  readonly reactions: AsyncCollection<ReactionRecord>;
  readonly dependencies: AsyncCollection<DependencyRecord>;
  readonly projects: AsyncCollection<ProjectRecord>;
  readonly projectCards: AsyncCollection<ProjectCardRecord>;
  readonly pulls: AsyncCollection<PullRecord>;
  readonly reviews: AsyncCollection<ReviewRecord>;
  readonly reviewComments: AsyncCollection<ReviewCommentRecord>;
  readonly labels: AsyncCollection<LabelRecord>;
  readonly milestones: AsyncCollection<MilestoneRecord>;
  readonly protections: AsyncCollection<ProtectionRecord>;
  readonly stars: AsyncCollection<StarRecord>;
  readonly watches: AsyncCollection<WatchRecord>;
  readonly releases: AsyncCollection<ReleaseRecord>;
  readonly webhooks: AsyncCollection<WebhookRecord>;
  readonly webhookDeliveries: AsyncCollection<WebhookDeliveryRecord>;
  readonly mergeQueue: AsyncCollection<MergeQueueRecord>;
  readonly checkRuns: AsyncCollection<CheckRunRecord>;
  readonly statuses: AsyncCollection<StatusRecord>;
  readonly runs: AsyncCollection<RunRecord>;
  readonly jobs: AsyncCollection<JobRecord>;
  readonly artifacts: AsyncCollection<ArtifactRecord>;
  readonly counters: AsyncCollection<CounterRecord>;
  /**
   * The next number, allocated by one atomic upsert. Issues and pull requests share the
   * sequence: `/issues/N` and `/pulls/N` must be the same object's two views.
   */
  allocate(kind: AllocateKind): Promise<number>;
  /**
   * The references recorded on one record's text (0071), same repository first.
   *
   * A reference is a row written with the text that made it, so this is one indexed read.
   * A target that no longer exists is dropped rather than drawn: a link to a deleted record
   * is not a fact about anything.
   */
  links(number: number): Promise<IssueLink[]>;
  /**
   * The issues this pull's own text asks to close on merge (0078). Only the pull's title
   * and body count: a comment that says `fixes #3` is a person talking, not the pull.
   */
  closingLinks(number: number): Promise<number[]>;
  /**
   * Comment counts for a page of subjects, in one grouped query.
   *
   * `kind = 'comments'` is written as a literal rather than bound so SQLite can prove the
   * partial index from 0011 applies; reading all the comments to count them per issue was
   * most of the issue list's cost (performance.md).
   */
  commentCounts(type: "issue" | "pull", numbers: readonly number[]): Promise<Map<number, number>>;
  /** Until uploads move to object storage (0024), logs and assets are still files. */
  runDir(runId: string): string;
  assetsDir(releaseId: string): string;
  /** No projection to flush. Kept so a caller written against Store compiles. */
  flush(): Promise<void>;
  /** Nothing can be corrupt that SQL accepted. Kept for the same reason. */
  corruption(): string | undefined;
}

/**
 * The statement that appends an audit record, for callers that must land it in the same
 * transaction as the change it describes (0038). `SqlAuditCollection.append` uses the
 * same shape, so one rule about what a record contains exists in one place.
 */
export function auditStatement(record: AuditRecord): SqlStatement {
  return {
    sql: `INSERT INTO audit (id, at, actor, action, scope, target, ip, user_agent, detail)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      record.id,
      record.at,
      JSON.stringify(record.actor),
      record.action,
      record.scope,
      record.target,
      record.ip ?? null,
      record.userAgent ?? null,
      JSON.stringify(record.detail ?? {}),
    ],
  };
}

export interface SearchHit {
  kind: string;
  scope: string;
  id: string;
}

export interface SearchInput {
  /** Free-text terms; every term must appear (0023). */
  terms: string[];
  kinds?: string[];
  scope?: string;
  limit?: number;
}

export interface SqlStore {
  readonly objects: ObjectStore;
  readonly collaborators: AsyncCollection<CollaboratorRecord>;
  readonly repositories: AsyncCollection<RepositoryMeta>;
  readonly revocations: AsyncCollection<RevocationRecord>;
  readonly notifications: AsyncCollection<NotificationRecord>;
  readonly users: AsyncCollection<UserRecord>;
  readonly groups: AsyncCollection<GroupRecord>;
  readonly teams: AsyncCollection<TeamRecord>;
  readonly deviceCodes: AsyncCollection<DeviceCodeRecord>;
  readonly audit: SqlAuditCollection;
  readonly outbox: AsyncCollection<OutboxRecord>;
  readonly avatars: AsyncCollection<AvatarRecord>;
  readonly sessions: AsyncCollection<SessionRecord>;
  readonly follows: AsyncCollection<FollowRecord>;
  /** Blocks, by blocker and blocked login (0087). */
  readonly blocks: AsyncCollection<BlockRecord>;
  /** Boards owned by an organisation rather than a repository (0088). */
  readonly groupProjects: AsyncCollection<ProjectRecord>;
  readonly groupProjectCards: AsyncCollection<ProjectCardRecord>;
  /** OpenPGP and SSH signing keys, by login (0086). */
  readonly gpgKeys: AsyncCollection<GpgKeyRecord>;
  readonly sshSigningKeys: AsyncCollection<SshSigningKeyRecord>;
  readonly groupWebhooks: AsyncCollection<GroupWebhookRecord>;
  readonly groupWebhookDeliveries: AsyncCollection<GroupWebhookDeliveryRecord>;
  /** Personal access tokens (0067), kept in their own table so lookup is by hash. */
  readonly tokens: TokenRegistry;
  /** API budgets (0069), in the store so every replica spends the same counter. */
  readonly usage: ApiUsageStore;
  /** Append-only; there is no update path and `delete` throws. */
  appendAudit(record: AuditRecord): Promise<AuditRecord>;
  /**
   * One write: the record and the audit row that explains it (0038). Used where the
   * caller has no HTTP context — the merge path runs from REST, GraphQL and the queue —
   * and where a compare-and-set loop must retry both halves together.
   */
  putWithAudit<T extends Versioned>(
    collection: AsyncCollection<T>,
    record: T,
    expectedVersion: number | undefined,
    audit: AuditRecord,
  ): Promise<T>;
  /** Queue entries claimed under a lease (0026). */
  readonly leases: LeaseTable;
  /** The schema version the store holds, for the upgrade gate and diagnostics. */
  schemaVersion(): Promise<number>;
  /**
   * Full-text search over the indexed kinds (0023). A term is quoted for FTS5, so a
   * caller's punctuation cannot turn into query syntax.
   */
  search(input: SearchInput): Promise<SearchHit[]>;
  /**
   * Subjects the issue/pull candidate index can nominate for these terms (0070).
   * `undefined` means the index cannot answer and the caller must scan.
   */
  searchIssueCandidates(
    input: IssueCandidateInput,
  ): Promise<Map<string, ScopeCandidates> | undefined>;
  /** Comment fragments the matcher needs, for the subjects the index nominated. */
  searchIndexedComments(input: {
    scope: string;
    subjects: Array<{ kind: "issue" | "pull"; subject: string }>;
  }): Promise<Map<string, IndexedComment[]>>;
  avatarDir(): string;
  repo(key: string): SqlRepoStore;
  flush(): Promise<void>;
  close(): Promise<void>;
  corruption(): string | undefined;
}

export interface SqlStoreOptions {
  driver: SqlDriver;
  /** Seconds since the epoch, as the rest of the application uses. */
  now: () => number;
  /** The schema this binary speaks. Defaults to the bundled version. */
  expectedVersion?: number;
  /**
   * Base for job logs and for the volume backend of uploads. The rows never hold a path
   * outside their own records; 0024 puts the bytes in a bucket when one is configured.
   */
  dataDir?: string;
  /** Korrekt's bucket; absent means the data volume (the pre-0024 shape). */
  objects?: ObjectStore;
}

function repoDir(dataDir: string, key: string): string {
  const segments = key.split("/");

  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\\") ||
        segment.includes("/"),
    )
  ) {
    throw new Error(`repository key is not a safe path: ${JSON.stringify(key)}`);
  }

  return join(dataDir, ...segments);
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function repositorySearch(record: RepositoryMeta): SearchDocument {
  return {
    title: record.key || record.id,
    body: [record.description, record.homepage ?? "", ...strings(record.topics)]
      .filter((part) => part !== "")
      .join("\n"),
  };
}

function issueSearch(record: IssueRecord): SearchDocument {
  return { title: record.title, body: record.body };
}

function pullSearch(record: PullRecord): SearchDocument {
  return { title: record.title, body: record.body };
}

/** The references one record's text made (0071), in the shape the collection records. */
function referenceRows(body: string, subjectNumber: number): LinkRow[] {
  return findReferences(body).map((reference) => ({
    subjectNumber,
    targetNumber: reference.number,
    ...(reference.scope === undefined ? {} : { targetScope: reference.scope }),
    ...(reference.closes ? { closes: true } : {}),
  }));
}

const COUNTER_KIND = "counters";

interface CounterRow {
  name: string;
  value: number;
}

/**
 * The `counters` table behind the `Collection<CounterRecord>` shape.
 *
 * JSONL stored `{id, version, next}` as a record. In SQL the value lives in its own row
 * so allocation is one atomic statement; this adapter keeps `repo.counters` honest for
 * the admin view without pretending a counter is a versioned record.
 */
class SqlCounters implements AsyncCollection<CounterRecord> {
  readonly #driver: SqlDriver;
  readonly #scope: string;

  constructor(driver: SqlDriver, scope: string) {
    this.#driver = driver;
    this.#scope = scope;
  }

  async #row(name: string): Promise<CounterRow | undefined> {
    const rows = await this.#driver.query<CounterRow>(
      "SELECT name, value FROM counters WHERE kind = ? AND scope = ? AND name = ?",
      [COUNTER_KIND, this.#scope, name],
    );
    return rows[0];
  }

  #decode(row: CounterRow): CounterRecord {
    return { id: row.name, version: Number(row.value), next: Number(row.value) + 1 };
  }

  async get(id: string): Promise<CounterRecord | undefined> {
    const row = await this.#row(id);
    return row ? this.#decode(row) : undefined;
  }

  async has(id: string): Promise<boolean> {
    return (await this.#row(id)) !== undefined;
  }

  async list(): Promise<CounterRecord[]> {
    const rows = await this.#driver.query<CounterRow>(
      "SELECT name, value FROM counters WHERE kind = ? AND scope = ? ORDER BY name ASC",
      [COUNTER_KIND, this.#scope],
      "weak",
    );
    return rows.map((row) => this.#decode(row));
  }

  async listByIds(ids: readonly string[]): Promise<CounterRecord[]> {
    const wanted = new Set(ids);
    return (await this.list()).filter((record) => wanted.has(record.id));
  }

  async size(): Promise<number> {
    const rows = await this.#driver.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM counters WHERE kind = ? AND scope = ?",
      [COUNTER_KIND, this.#scope],
      "weak",
    );
    return Number(rows[0]?.count ?? 0);
  }

  async nextVersion(id: string): Promise<number> {
    const row = await this.#row(id);
    return (row ? Number(row.value) : 0) + 1;
  }

  async put(record: CounterRecord, expectedVersion?: number): Promise<CounterRecord> {
    const value = Math.max(0, Math.trunc(record.next) - 1);
    const current = await this.#row(record.id);

    if (expectedVersion !== undefined) {
      if (expectedVersion === 0) {
        if (current) throw new ConflictError(`${record.id} already exists`);
      } else if (!current || Number(current.value) !== expectedVersion) {
        throw new ConflictError(
          `${record.id} is at ${current?.value ?? 0}, expected ${expectedVersion}`,
        );
      }
    }

    if (!current) {
      try {
        await this.#driver.execute(
          "INSERT INTO counters (kind, scope, name, value) VALUES (?, ?, ?, ?)",
          [COUNTER_KIND, this.#scope, record.id, value],
        );
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new ConflictError(`${record.id} already exists`);
        }
        throw failure;
      }
    } else {
      const result = await this.#driver.execute(
        `UPDATE counters SET value = ?
          WHERE kind = ? AND scope = ? AND name = ? AND value = ?`,
        [value, COUNTER_KIND, this.#scope, record.id, Number(current.value)],
      );
      if (result.changes !== 1) {
        throw new ConflictError(`${record.id} changed while it was being written`);
      }
    }
    return { id: record.id, version: value, next: value + 1 };
  }

  async delete(id: string, expectedVersion?: number): Promise<void> {
    const current = await this.#row(id);
    if (!current) throw new NotFoundError(`${id} does not exist`);
    if (expectedVersion !== undefined && Number(current.value) !== expectedVersion) {
      throw new ConflictError(`${id} is at ${current.value}, expected ${expectedVersion}`);
    }
    await this.#driver.execute("DELETE FROM counters WHERE kind = ? AND scope = ? AND name = ?", [
      COUNTER_KIND,
      this.#scope,
      id,
    ]);
  }
}

export interface LeaseInput {
  kind: string;
  scope?: string;
  /** Opaque to the store: the merge queue keeps its entry JSON here. */
  payload: string;
  /** Defaults to `queued`. */
  state?: string;
  dedupeKey?: string;
  id?: string;
  now?: number;
}

export interface ClaimOptions {
  kind: string;
  owner: string;
  now?: number;
  ttlSeconds?: number;
  /** Only rows in this state are claimed. Defaults to `queued`. */
  state?: string;
  scope?: string;
}

export interface LeaseRow {
  id: string;
  kind: string;
  scope: string;
  payload: string;
  state: string;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  dedupeKey: string | null;
  createdAt: number;
  updatedAt: number;
}

const LEASE_COLUMNS = `id, kind, scope, payload, state,
  lease_owner AS leaseOwner, lease_expires_at AS leaseExpiresAt,
  attempts, dedupe_key AS dedupeKey, created_at AS createdAt, updated_at AS updatedAt`;

/**
 * One row of work claimed under a lease (0026).
 *
 * Claiming is a conditional UPDATE, not a read followed by a write: two replicas that
 * race for the same row both run it, and exactly one sees `changes = 1`.
 */
export class LeaseTable {
  readonly #driver: SqlDriver;
  readonly #now: () => number;

  constructor(driver: SqlDriver, now: () => number) {
    this.#driver = driver;
    this.#now = now;
  }

  async #get(id: string): Promise<LeaseRow | undefined> {
    const rows = await this.#driver.query<LeaseRow>(
      `SELECT ${LEASE_COLUMNS} FROM leases WHERE id = ?`,
      [id],
    );
    return rows[0];
  }

  get(id: string): Promise<LeaseRow | undefined> {
    return this.#get(id);
  }

  async list(filter: { kind?: string; scope?: string; state?: string } = {}): Promise<LeaseRow[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.kind !== undefined) {
      where.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.scope !== undefined) {
      where.push("scope = ?");
      params.push(filter.scope);
    }
    if (filter.state !== undefined) {
      where.push("state = ?");
      params.push(filter.state);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    return this.#driver.query<LeaseRow>(
      `SELECT ${LEASE_COLUMNS} FROM leases ${clause} ORDER BY created_at ASC, id ASC`,
      params,
      "weak",
    );
  }

  /**
   * Adds a row. `dedupeKey` makes an enqueue idempotent for the same (kind, scope), which
   * is what stops a retried trigger from queueing the same merge twice.
   */
  async enqueue(input: LeaseInput): Promise<LeaseRow> {
    const now = input.now ?? this.#now();
    const scope = input.scope ?? "";
    if (input.dedupeKey) {
      const existing = await this.#driver.query<LeaseRow>(
        `SELECT ${LEASE_COLUMNS} FROM leases
          WHERE kind = ? AND scope = ? AND dedupe_key = ? LIMIT 1`,
        [input.kind, scope, input.dedupeKey],
      );
      if (existing[0]) return existing[0];
    }

    const id = input.id ?? `lease_${crypto.randomUUID()}`;
    await this.#driver.execute(
      `INSERT INTO leases
         (id, kind, scope, payload, state, lease_owner, lease_expires_at,
          attempts, dedupe_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?)`,
      [
        id,
        input.kind,
        scope,
        input.payload,
        input.state ?? "queued",
        input.dedupeKey ?? null,
        now,
        now,
      ],
    );
    const row = await this.#get(id);
    if (!row) throw new Error(`lease ${id} vanished after insert`);
    return row;
  }

  /**
   * Claims one claimable row. The candidate list is advisory; the UPDATE's guard is what
   * decides, so a lost race falls through to the next candidate instead of double-claiming.
   */
  async claim(options: ClaimOptions): Promise<LeaseRow | undefined> {
    // An owner is what makes a lease exclusive. Without one the guard updates no row and
    // the caller sees "nothing to do", which reads like an empty queue rather than a bug.
    if (!options.owner) throw new Error("a lease claim needs an owner");
    const now = options.now ?? this.#now();
    const ttl = options.ttlSeconds ?? 60;
    const expiresAt = now + ttl;
    const state = options.state ?? "queued";

    const where = [
      "kind = ?",
      "state = ?",
      "(lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)",
    ];
    const params: SqlValue[] = [options.kind, state, now];
    if (options.scope !== undefined) {
      where.push("scope = ?");
      params.push(options.scope);
    }

    const candidates = await this.#driver.query<{ id: string }>(
      `SELECT id FROM leases WHERE ${where.join(" AND ")}
        ORDER BY created_at ASC, id ASC LIMIT 25`,
      params,
      "strong",
    );

    for (const candidate of candidates) {
      const result = await this.#driver.execute(
        `UPDATE leases
            SET lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
          WHERE id = ? AND kind = ? AND state = ?
            AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        [options.owner, expiresAt, now, candidate.id, options.kind, state, now],
      );
      if (result.changes === 1) return this.#get(candidate.id);
    }
    return undefined;
  }

  /**
   * Claims one named row. The merge queue names its lease after the entry it guards, so
   * "the next claimable row" is the wrong question: a replica must be able to ask whether
   * *this* entry is free without racing another entry into its place.
   */
  async claimById(id: string, options: ClaimByIdOptions): Promise<LeaseRow | undefined> {
    if (!options.owner) throw new Error("a lease claim needs an owner");
    const now = options.now ?? this.#now();
    const expiresAt = now + (options.ttlSeconds ?? 60);
    const stateClause = options.state === undefined ? "" : " AND state = ?";
    const params: SqlValue[] = [options.owner, expiresAt, now, id, now];
    if (options.state !== undefined) params.push(options.state);

    const result = await this.#driver.execute(
      `UPDATE leases
          SET lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)${stateClause}`,
      params,
    );
    if (result.changes !== 1) return undefined;
    return this.#get(id);
  }

  /** Extends a lease the caller still owns. An expired lease cannot be renewed. */
  async renew(
    id: string,
    owner: string,
    options: { now?: number; ttlSeconds?: number } = {},
  ): Promise<boolean> {
    const now = options.now ?? this.#now();
    const result = await this.#driver.execute(
      `UPDATE leases SET lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND lease_owner = ?
          AND (lease_expires_at IS NULL OR lease_expires_at > ?)`,
      [now + (options.ttlSeconds ?? 60), now, id, owner, now],
    );
    return result.changes === 1;
  }

  /** Gives the row back, optionally moving it to a new state. */
  async release(
    id: string,
    owner: string,
    options: { state?: string; now?: number } = {},
  ): Promise<boolean> {
    const now = options.now ?? this.#now();
    const result = await this.#driver.execute(
      `UPDATE leases
          SET lease_owner = NULL, lease_expires_at = NULL, state = COALESCE(?, state), updated_at = ?
        WHERE id = ? AND lease_owner = ?`,
      [options.state ?? null, now, id, owner],
    );
    return result.changes === 1;
  }

  /** Clears leases whose owner is gone, so any replica may claim the work again. */
  async reap(options: { now?: number; kind?: string; state?: string } = {}): Promise<number> {
    const now = options.now ?? this.#now();
    const where = [
      "lease_owner IS NOT NULL",
      "lease_expires_at IS NOT NULL",
      "lease_expires_at <= ?",
    ];
    const conditions: SqlValue[] = [now];
    if (options.kind !== undefined) {
      where.push("kind = ?");
      conditions.push(options.kind);
    }
    if (options.state !== undefined) {
      where.push("state = ?");
      conditions.push(options.state);
    }
    const result = await this.#driver.execute(
      `UPDATE leases SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE ${where.join(" AND ")}`,
      [now, ...conditions],
    );
    return result.changes;
  }
}

export async function createSqlStore(options: SqlStoreOptions): Promise<SqlStore> {
  const { driver } = options;
  const now = options.now;
  const expectedVersion = options.expectedVersion ?? EXPECTED_SCHEMA_VERSION;

  const found = await schemaVersion(driver);
  if (found !== expectedVersion) throw new SchemaMismatchError(expectedVersion, found);

  const dataDir = options.dataDir ?? process.env.KORREKT_DATA_DIR ?? "data";
  const objects = options.objects ?? new DiskObjectStore(dataDir);

  function globalCollection<T extends Versioned>(
    kind: string,
    search?: (record: T) => SearchDocument | undefined,
    strong = false,
  ): AsyncCollection<T> {
    return new SqlCollection<T>({
      driver,
      kind,
      scope: "",
      now,
      ...(search ? { search } : {}),
      ...(strong ? { strong } : {}),
    });
  }

  // Strong for anything that decides access, so a follower's lag cannot grant it (0007).
  const repositories = globalCollection<RepositoryMeta>("repositories", repositorySearch, true);
  const revocations = globalCollection<RevocationRecord>("revocations", undefined, true);
  const notifications = globalCollection<NotificationRecord>("notifications");
  const users = globalCollection<UserRecord>("users", undefined, true);
  const groups = globalCollection<GroupRecord>("groups", undefined, true);
  const teams = globalCollection<TeamRecord>("teams", undefined, true);
  // Strong: a collaborator grant decides access, and a follower's lag must not hide it.
  const collaborators = globalCollection<CollaboratorRecord>("collaborators", undefined, true);
  const deviceCodes = globalCollection<DeviceCodeRecord>("deviceCodes", undefined, true);
  const outbox = globalCollection<OutboxRecord>("outbox");
  const avatars = globalCollection<AvatarRecord>("avatars");
  const sessions = globalCollection<SessionRecord>("sessions", undefined, true);
  const follows = globalCollection<FollowRecord>("follows");
  const blocks = globalCollection<BlockRecord>("blocks");
  const groupProjects = globalCollection<ProjectRecord>("groupProjects");
  const groupProjectCards = globalCollection<ProjectCardRecord>("groupProjectCards");
  // Strong: a removed key must stop verifying a commit on the next read, not on the next
  // snapshot. The badge is a claim about a person, so a stale one is the wrong direction.
  const gpgKeys = globalCollection<GpgKeyRecord>("gpgKeys", undefined, true);
  const sshSigningKeys = globalCollection<SshSigningKeyRecord>("sshSigningKeys", undefined, true);
  const groupWebhooks = globalCollection<GroupWebhookRecord>("groupWebhooks");
  const groupWebhookDeliveries =
    globalCollection<GroupWebhookDeliveryRecord>("groupWebhookDeliveries");
  const tokens = createTokenRegistry(driver);
  const usage = createApiUsageStore(driver);
  const audit = new SqlAuditCollection(driver);
  const leases = new LeaseTable(driver, now);

  const repos = new Map<string, SqlRepoStore>();

  function repo(key: string): SqlRepoStore {
    const existing = repos.get(key);
    if (existing) return existing;

    const dir = repoDir(dataDir, key);
    const scoped = <T extends Versioned>(
      kind: string,
      search?: (record: T) => SearchDocument | undefined,
      links?: (record: T) => LinkRow[],
      textIndex?: TextIndexer<T>,
    ): AsyncCollection<T> =>
      new SqlCollection<T>({
        driver,
        kind,
        scope: key,
        now,
        ...(search ? { search } : {}),
        ...(links ? { links } : {}),
        ...(textIndex ? { textIndex } : {}),
      });

    const counters = new SqlCounters(driver, key);

    const state: SqlRepoStore = {
      key,
      objects,
      issues: scoped<IssueRecord>(
        "issues",
        issueSearch,
        // A title is the record's own text too: `Fixes #12` there is as deliberate as in
        // the body, and a reference in it is drawn the same way.
        (issue) => referenceRows(`${issue.title}\n${issue.body}`, issue.number),
        issueTextIndex(key),
      ),
      comments: scoped<CommentRecord>(
        "comments",
        undefined,
        (comment) => referenceRows(comment.body, comment.subjectNumber),
        commentTextIndex(key),
      ),
      pulls: scoped<PullRecord>(
        "pulls",
        pullSearch,
        (pull) => referenceRows(`${pull.title}\n${pull.body}`, pull.number),
        pullTextIndex(key),
      ),
      reactions: scoped<ReactionRecord>("reactions"),
      dependencies: scoped<DependencyRecord>("dependencies"),
      projects: scoped<ProjectRecord>("projects"),
      projectCards: scoped<ProjectCardRecord>("projectCards"),
      reviews: scoped<ReviewRecord>("reviews"),
      reviewComments: scoped<ReviewCommentRecord>(
        "reviewComments",
        undefined,
        undefined,
        reviewCommentTextIndex(key),
      ),
      labels: scoped<LabelRecord>("labels"),
      milestones: scoped<MilestoneRecord>("milestones"),
      protections: scoped<ProtectionRecord>("protections"),
      stars: scoped<StarRecord>("stars"),
      watches: scoped<WatchRecord>("watches"),
      releases: scoped<ReleaseRecord>("releases"),
      webhooks: scoped<WebhookRecord>("webhooks"),
      webhookDeliveries: scoped<WebhookDeliveryRecord>("webhookDeliveries"),
      mergeQueue: scoped<MergeQueueRecord>("mergeQueue"),
      checkRuns: scoped<CheckRunRecord>("checkRuns"),
      statuses: scoped<StatusRecord>("statuses"),
      runs: scoped<RunRecord>("runs"),
      jobs: scoped<JobRecord>("jobs"),
      artifacts: scoped<ArtifactRecord>("artifacts"),
      counters,

      async allocate(kind) {
        // One statement, so two replicas cannot be handed the same number. `pull` uses
        // the issue sequence on purpose: a number addresses both views of one object.
        const name = kind === "pull" ? "issue" : kind;
        // `executeRows`, not `query`: rqlite's query endpoint serves only reads, and this
        // statement is a write even though it ends in RETURNING.
        const rows = await driver.executeRows<{ value: number }>(
          `INSERT INTO counters (kind, scope, name, value) VALUES (?, ?, ?, 1)
           ON CONFLICT(kind, scope, name) DO UPDATE SET value = counters.value + 1
           RETURNING value`,
          [COUNTER_KIND, key, name],
        );
        const value = Number(rows[0]?.value);
        if (!Number.isFinite(value)) {
          throw new Error(`counter ${name} in ${key} returned no value`);
        }
        return value;
      },

      async closingLinks(number) {
        const rows = await driver.query<{ target_number: number }>(
          `SELECT DISTINCT target_number FROM issue_links
            WHERE scope = ? AND subject_number = ? AND via_kind = 'pulls'
              AND target_scope = ? AND closes = 1
            ORDER BY target_number
            LIMIT 50`,
          [key, number, key],
          "weak",
        );
        return rows.map((row) => Number(row.target_number));
      },

      async links(number) {
        const rows = await driver.query<{ target_scope: string; target_number: number }>(
          `SELECT target_scope, target_number FROM issue_links
            WHERE scope = ? AND subject_number = ?
            ORDER BY target_scope ASC, target_number ASC
            LIMIT 50`,
          [key, number],
          "weak",
        );
        const local = rows.filter((row) => row.target_scope === key);
        const resolved = new Map<
          number,
          { kind: "issue" | "pull"; title: string; state: string }
        >();

        if (local.length > 0) {
          const ids = local.map((row) => String(row.target_number));
          const found = await driver.query<{ kind: string; doc: string }>(
            `SELECT kind, doc FROM records
              WHERE scope = ? AND kind IN ('issues', 'pulls')
                AND id IN (${ids.map(() => "?").join(", ")})`,
            [key, ...ids],
            "weak",
          );
          for (const row of found) {
            try {
              const doc = JSON.parse(row.doc) as { number: number; title: string; state: string };
              resolved.set(Number(doc.number), {
                kind: row.kind === "pulls" ? "pull" : "issue",
                title: doc.title,
                state: doc.state,
              });
            } catch {
              // A record that will not parse is not a link target. Its own pane reports the
              // corruption; a reference to it does not repeat the error.
            }
          }
        }

        const out: IssueLink[] = [];
        for (const row of local) {
          const hit = resolved.get(Number(row.target_number));
          if (!hit) continue;
          out.push({ scope: key, number: Number(row.target_number), ...hit });
        }
        for (const row of rows) {
          if (row.target_scope === key) continue;
          out.push({ scope: row.target_scope, number: Number(row.target_number) });
        }
        return out;
      },

      async commentCounts(type, numbers) {
        const wanted = [...new Set(numbers)];
        const counts = new Map<number, number>();
        // Same 500-row chunking as `listByIds`: the store's variable limit is a runtime
        // surprise, and `json_each` keeps this one statement per chunk.
        for (let index = 0; index < wanted.length; index += 500) {
          const chunk = wanted.slice(index, index + 500);
          const rows = await driver.query<{ subject: number; count: number }>(
            `SELECT json_extract(doc, '$.subjectNumber') AS subject, COUNT(*) AS count
               FROM records
              WHERE kind = 'comments' AND scope = ?
                AND json_extract(doc, '$.subjectType') = ?
                AND json_extract(doc, '$.subjectNumber') IN (SELECT value FROM json_each(?))
              GROUP BY subject`,
            [key, type, JSON.stringify(chunk)],
            "weak",
          );
          for (const row of rows) counts.set(Number(row.subject), Number(row.count));
        }
        return counts;
      },

      runDir(runId) {
        const path = join(dir, "runs", runId);
        mkdirSync(path, { recursive: true });
        return path;
      },

      assetsDir(releaseId) {
        const path = join(dir, "assets", releaseId);
        mkdirSync(path, { recursive: true });
        return path;
      },

      async flush() {},

      corruption() {
        return undefined;
      },
    };

    repos.set(key, state);
    return state;
  }

  return {
    objects,
    repositories,
    revocations,
    notifications,
    users,
    groups,
    teams,
    collaborators,
    deviceCodes,
    audit,
    outbox,
    avatars,
    sessions,
    follows,
    blocks,
    groupProjects,
    groupProjectCards,
    gpgKeys,
    sshSigningKeys,
    groupWebhooks,
    groupWebhookDeliveries,
    tokens,
    usage,
    leases,
    schemaVersion: () => schemaVersion(driver),
    async search(input) {
      const terms = input.terms.map((term) => term.trim()).filter((term) => term !== "");
      if (terms.length === 0) return [];
      // Prefix matching, because the caller's matcher is substring-based: without it a
      // search for "widg" would find nothing the scan would have found.
      const match = terms.map((term) => `"${term.replace(/"/g, '""')}"*`).join(" AND ");
      const where = ["search_fts MATCH ?"];
      const params: SqlValue[] = [match];
      if (input.kinds && input.kinds.length > 0) {
        where.push(`s.kind IN (${input.kinds.map(() => "?").join(", ")})`);
        params.push(...input.kinds);
      }
      if (input.scope !== undefined) {
        where.push("s.scope = ?");
        params.push(input.scope);
      }
      params.push(Math.min(Math.max(input.limit ?? 200, 1), 1000));
      const rows = await driver.query<SearchHit>(
        `SELECT s.kind AS kind, s.scope AS scope, s.id AS id
           FROM search_fts f
           JOIN search s ON s.rowid = f.rowid
          WHERE ${where.join(" AND ")}
          ORDER BY rank
          LIMIT ?`,
        params,
      );
      return rows;
    },
    searchIssueCandidates: (input) => searchIssueCandidates(driver, input),
    searchIndexedComments: (input) => searchIndexedComments(driver, input),
    appendAudit: (record) => audit.append(record),
    async putWithAudit(collection, record, expectedVersion, entry) {
      const atomic = collection as unknown as {
        putWith?: (
          record: Versioned,
          expectedVersion: number | undefined,
          extra: SqlStatement[],
        ) => Promise<Versioned>;
      };
      if (atomic.putWith) {
        const written = await atomic.putWith(record, expectedVersion, [auditStatement(entry)]);
        return written as typeof record;
      }
      const written = await collection.put(record, expectedVersion);
      await audit.append(entry);
      return written;
    },
    repo,

    avatarDir() {
      const path = join(dataDir, "avatars");
      mkdirSync(path, { recursive: true });
      return path;
    },

    async flush() {},

    async close() {
      driver.close();
    },

    corruption() {
      return undefined;
    },
  };
}
