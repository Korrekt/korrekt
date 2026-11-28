/**
 * The store on rqlite (0007).
 *
 * There is no projection and no writer lock: any replica may serve any request, and
 * compare-and-set in the SQL statement is what makes that safe. This file wires the
 * deployment-wide collections; one repository's are built in `repo-store.ts`.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { DiskObjectStore } from "../objects";
import type { ObjectStore } from "../objects";
import { SchemaMismatchError, schemaVersion } from "../migrate";
import { createTokenRegistry } from "../token-registry";
import { createApiUsageStore } from "../api-usage";
import { searchIndexedComments, searchIssueCandidates } from "../search-index";
import { EXPECTED_SCHEMA_VERSION } from "../schema";
import { SqlAuditCollection, SqlCollection } from "../sql-collection";
import type { AsyncCollection, SearchDocument } from "../sql-collection";
import type { SqlStatement, SqlValue } from "../sql";
import type {
  ApiUsageStore,
  ArtifactRecord,
  AuditRecord,
  AvatarRecord,
  BlockRecord,
  CheckRunRecord,
  ClaimByIdOptions,
  CollaboratorRecord,
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  DeviceCodeRecord,
  FollowRecord,
  GpgKeyRecord,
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
  RepositoryMeta,
  ReviewCommentRecord,
  ReviewRecord,
  RevocationRecord,
  RunRecord,
  SessionRecord,
  SshSigningKeyRecord,
  StarRecord,
  StatusRecord,
  TeamRecord,
  TokenRegistry,
  UserRecord,
  Versioned,
  WatchRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../types";
import { auditStatement } from "./audit";
import { repositorySearch } from "./documents";
import { LeaseTable } from "./leases";
import { createSqlRepoFactory } from "./repo-store";
import { SqlRelations } from "./relations";
import type { SearchHit, SqlRepoStore, SqlStore, SqlStoreOptions } from "./types";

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
  // Not a collection: both ends are indexed columns, and the row belongs to neither
  // repository (0110).
  const relations = new SqlRelations(driver);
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
  const repo = createSqlRepoFactory({ driver, now, dataDir, objects, repos });

  /**
   * The record kinds a console draws. A write to one of these is a change a reader can see;
   * a star, a label rename or a protection rule is not, and must not reload a page (0098).
   */
  const consoleKinds = ["issues", "pulls", "comments", "reviews", "reviewComments", "projectCards"];
  /**
   * One repository's revision: a count for the inserts and deletes a timestamp cannot show,
   * a newest write for the edits it can. One query, because the feed asks on an interval.
   */
  async function repositoryRevision(scope: string) {
    const [row] = await driver.query<{ total: number; latest: number | null }>(
      `SELECT COUNT(*) AS total, MAX(updated_at) AS latest
         FROM records
        WHERE scope = ? AND kind IN (${consoleKinds.map(() => "?").join(", ")})`,
      [scope, ...consoleKinds],
      "weak",
    );
    return { total: row?.total ?? 0, ...(row?.latest ? { latest: row.latest } : {}) };
  }

  return {
    objects,
    repositories,
    revocations,
    relations,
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
    repositoryRevision,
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
