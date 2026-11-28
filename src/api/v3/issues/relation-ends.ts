/**
 * One end of a relation, and whether this caller may see it (0110).
 *
 * A relation row names each end by `(repository key, number)`. Drawing an end means two
 * reads — the repository record for the visibility rung and the issue itself — and this
 * module keeps both answers for the request, because a route that answers two lists would
 * otherwise read the same repository and the same issue twice.
 *
 * An end whose repository the caller cannot read is not drawn at all: no title, no state,
 * not even the number (0110). 0090's rule for references is narrower only because there the
 * number was already in text the reader could read.
 */

import type { Access, ApiDeps } from "../helpers";
import { apiUrl, canRead, htmlUrl, numericId } from "../helpers";
import type { IssueRecord, RelationRecord } from "../../../store/types";

export interface IssueEnd {
  scope: string;
  number: number;
}

/** How a person writes an end, and how an audit entry names it: `owner/name#12`. */
export function refOf(end: IssueEnd): string {
  return `${end.scope}#${end.number}`;
}

export function sameEnd(left: IssueEnd, right: IssueEnd): boolean {
  return left.scope === right.scope && left.number === right.number;
}

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const REFERENCE = /^(?:([A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*)#)?(\d{1,10})$/;

/** An `owner/name` a request named, or undefined when it is not one. */
export function repositoryKey(value: unknown): string | undefined {
  return typeof value === "string" && REPOSITORY.test(value.trim()) ? value.trim() : undefined;
}

/**
 * An issue named the way a person writes it: `12`, `"12"` or `"owner/name#12"`.
 *
 * `scope` is absent when the reference means this repository. A bare `#` prefix is not
 * accepted here, because a request field that is already an issue number does not need
 * GitHub's prose punctuation.
 */
export function parseReference(value: unknown): { scope?: string; number: number } | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 ? { number: value } : undefined;
  }
  if (typeof value !== "string") return undefined;
  const match = REFERENCE.exec(value.trim());
  if (!match) return undefined;
  const number = Number(match[2]);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  return { ...(match[1] === undefined ? {} : { scope: match[1] }), number };
}

/** The issue JSON a dependency list or subtask list answers for one end. */
export interface DrawnEnd {
  id: number;
  number: number;
  repository: string;
  repository_url: string;
  title: string;
  state: string;
  html_url: string;
}

export interface RelationEnds {
  /** Every relation row naming this issue on either end — one indexed read (0110). */
  touching(end: IssueEnd): Promise<RelationRecord[]>;
  /** Whether the caller may read the repository an end is in (0073, 0110). */
  readable(scope: string): Promise<boolean>;
  /** The record behind an end, readable or not; the caller decides what a missing one says. */
  issue(scope: string, number: number): Promise<IssueRecord | undefined>;
  /** What a list draws for an end, or undefined when it must not be drawn. */
  draw(end: IssueEnd): Promise<DrawnEnd | undefined>;
}

/**
 * One viewer's view of relation ends for one request.
 *
 * The metadata lookup is cached per repository because the two sides of a pane ask about
 * the same far repository, and so is each end's issue: withdrawing a relation names both
 * ends twice — audit and answer.
 */
export function relationEnds(deps: ApiDeps, access: Access): RelationEnds {
  const readableScopes = new Map<string, Promise<boolean>>();
  const issues = new Map<string, Promise<IssueRecord | undefined>>();

  async function readable(scope: string): Promise<boolean> {
    const cached = readableScopes.get(scope);
    if (cached) return await cached;
    const asked = (async () => {
      const meta = await deps.store.repositories.get(scope);
      // No record is not public: metadata that cannot vouch for a repository closes it,
      // the same default `synthesizedMeta` gives a repository Enroute knows and this store
      // does not (0073).
      return meta
        ? canRead(access, scope, meta)
        : canRead(access, scope, { visibility: "organisation" as const, private: true });
    })();
    readableScopes.set(scope, asked);
    return await asked;
  }

  async function issue(scope: string, number: number): Promise<IssueRecord | undefined> {
    const key = `${scope}#${number}`;
    const cached = issues.get(key);
    if (cached) return await cached;
    const asked = deps.store.repo(scope).issues.get(String(number));
    issues.set(key, asked);
    return await asked;
  }

  return {
    touching: (end) => deps.store.relations.touching(end.scope, end.number),
    readable,
    issue,
    async draw(end) {
      if (!(await readable(end.scope))) return undefined;
      const record = await issue(end.scope, end.number);
      // An end that does not resolve is not a relation: a deleted issue leaves its rows,
      // and they are dropped by this read (0110, as 0082 and 0090 already did).
      if (!record) return undefined;
      return {
        id: numericId(`issue:${end.scope}:${end.number}`),
        number: record.number,
        repository: end.scope,
        repository_url: apiUrl(deps, `/repos/${end.scope}`),
        title: record.title,
        state: record.state,
        html_url: htmlUrl(deps, `/${end.scope}/issues/${record.number}`),
      };
    },
  };
}
