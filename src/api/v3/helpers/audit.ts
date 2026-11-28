import type { TokenClaims } from "../../../enroute/hooks/token";
import type {
  AtomicRelationTable,
  AuditAction,
  Collection,
  RelationRecord,
  RelationTable,
  Versioned,
} from "../../../store/types";
import type { SqlStatement } from "../../../store/sql";
import {
  buildAuditRecord,
  clientIp,
  clientUserAgent,
  recordAudit,
  type AuditInput,
} from "../../../lib/audit";
import { auditStatement } from "../../../store/sql-store";

import { type ApiContext, type ApiDeps } from "./deps";

/**
 * Record an audit entry for a request (D36).
 *
 * Every mutating route calls this with the claims it already holds. Address and agent
 * come from the request because the store has no idea who is connected; they are absent
 * rather than guessed when a proxy did not supply them.
 */
/**
 * The atomic pair: a change and the record of it, in one transaction (0038).
 *
 * On the SQL store this is a single rqlite batch, so a mutation that cannot be recorded
 * cannot land. The JSONL double used by route tests has no batch, so it does the two
 * writes in order — the double is for logic, not for proving atomicity.
 */
interface AtomicCollection<T extends Versioned> {
  putWith(record: T, expectedVersion: number | undefined, extra: SqlStatement[]): Promise<T>;
  deleteWith(id: string, expectedVersion: number | undefined, extra: SqlStatement[]): Promise<void>;
}

function isAtomic<T extends Versioned>(
  collection: Collection<T>,
): collection is Collection<T> & AtomicCollection<T> {
  return typeof (collection as unknown as AtomicCollection<T>).putWith === "function";
}

export interface MutationAudit {
  action: AuditAction;
  claims?: TokenClaims | null;
  /** Explicit scope, when the collection does not carry the repository itself. */
  scope?: string;
  target?: string;
  detail?: Record<string, unknown>;
}

function mutationAuditInput(c: ApiContext, deps: ApiDeps, input: MutationAudit): AuditInput {
  const claims = input.claims ?? c.get("claims");
  const header = (name: string) => c.req.header(name);
  const ip = clientIp({ get: header });
  const userAgent = clientUserAgent({ get: header });
  return {
    at: deps.now(),
    actor: claims ? { sub: claims.sub, login: claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  };
}

export async function putWithAudit<T extends Versioned>(
  c: ApiContext,
  deps: ApiDeps,
  collection: Collection<T>,
  record: T,
  expectedVersion: number | undefined,
  audit: MutationAudit,
): Promise<T> {
  return await putWithAuditInput(
    deps,
    collection,
    record,
    expectedVersion,
    mutationAuditInput(c, deps, audit),
  );
}

/**
 * The same atomic pair with the audit entry already built.
 *
 * REST derives the entry from a Hono context; a GraphQL mutation has no such object, and
 * a repository created over one must still write the record REST writes. Sharing this
 * function is what keeps the two from drifting into two audit formats.
 */
export async function putWithAuditInput<T extends Versioned>(
  deps: Pick<ApiDeps, "store">,
  collection: Collection<T>,
  record: T,
  expectedVersion: number | undefined,
  input: AuditInput,
): Promise<T> {
  if (isAtomic(collection)) {
    const entry = buildAuditRecord(input);
    return await collection.putWith(record, expectedVersion, [auditStatement(entry)]);
  }
  const written = await collection.put(record, expectedVersion);
  await recordAudit(deps.store, input);
  return written;
}

/**
 * The same atomic pair for a relation row (0110).
 *
 * A relation is global, so it is not a `Collection`: the ask is the table's own atomic
 * shape, and only when the table actually has one. The JSONL double deliberately does not,
 * because it cannot run a statement; a `putWith` it silently ignored would write no audit
 * row while looking atomic, so there the two writes happen in order (0038, rule 13).
 */
function isAtomicRelation(table: RelationTable): table is AtomicRelationTable {
  return typeof (table as Partial<AtomicRelationTable>).putWith === "function";
}

export async function putRelationWithAudit(
  c: ApiContext,
  deps: ApiDeps,
  record: RelationRecord,
  audit: MutationAudit,
): Promise<RelationRecord> {
  const input = mutationAuditInput(c, deps, audit);
  if (isAtomicRelation(deps.store.relations)) {
    return await deps.store.relations.putWith(record, [auditStatement(buildAuditRecord(input))]);
  }
  const written = await deps.store.relations.put(record);
  await recordAudit(deps.store, input);
  return written;
}

export async function deleteRelationWithAudit(
  c: ApiContext,
  deps: ApiDeps,
  id: string,
  audit: MutationAudit,
): Promise<void> {
  const input = mutationAuditInput(c, deps, audit);
  if (isAtomicRelation(deps.store.relations)) {
    await deps.store.relations.deleteWith(id, [auditStatement(buildAuditRecord(input))]);
    return;
  }
  await deps.store.relations.delete(id);
  await recordAudit(deps.store, input);
}

export async function deleteWithAudit<T extends Versioned>(
  c: ApiContext,
  deps: ApiDeps,
  collection: Collection<T>,
  id: string,
  expectedVersion: number | undefined,
  audit: MutationAudit,
): Promise<void> {
  if (isAtomic(collection)) {
    const entry = buildAuditRecord(mutationAuditInput(c, deps, audit));
    await collection.deleteWith(id, expectedVersion, [auditStatement(entry)]);
    return;
  }
  await collection.delete(id, expectedVersion);
  await recordAudit(deps.store, mutationAuditInput(c, deps, audit));
}

export async function auditRequest(
  c: ApiContext,
  deps: ApiDeps,
  input: {
    action: AuditAction;
    claims?: TokenClaims | null;
    scope?: string;
    target?: string;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  const claims = input.claims ?? c.get("claims");
  const header = (name: string) => c.req.header(name);
  await recordAudit(deps.store, {
    at: deps.now(),
    actor: claims ? { sub: claims.sub, login: claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(clientIp({ get: header }) ? { ip: clientIp({ get: header }) } : {}),
    ...(clientUserAgent({ get: header }) ? { userAgent: clientUserAgent({ get: header }) } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  });
}
