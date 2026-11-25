import { resolveLogin } from "./parse";
import type {
  SearchClause,
  SearchQuery,
  SearchSubject,
  SearchSubjectKind,
  MatchOptions,
} from "./types";

const TEXT_FIELDS: Record<SearchSubjectKind, readonly string[]> = {
  issue: ["title", "body", "comments"],
  pull: ["title", "body", "comments"],
  // Repository search reads name/description/topics. A README is not in the projection
  // (`RepositoryMeta` has no readme), so `in:readme` cannot be answered.
  repository: ["name", "description", "topics", "readme"],
};

export function textFields(query: SearchQuery, kind: SearchSubjectKind): readonly string[] | null {
  const chosen = query.clauses
    .filter((clause) => clause.qualifier === "in" && !clause.negated)
    .map((clause) => clause.value.toLowerCase());
  if (chosen.length === 0) return TEXT_FIELDS[kind];
  const allowed = new Set(TEXT_FIELDS[kind]);
  for (const field of chosen) if (!allowed.has(field)) return null;
  return chosen;
}

export function fieldText(subject: SearchSubject, field: string): string[] | undefined {
  switch (field) {
    case "title":
    case "name":
      return subject.title === undefined ? undefined : [subject.title];
    case "body":
    case "description":
      return subject.body === undefined ? undefined : [subject.body];
    case "comments":
      return subject.comments;
    case "topics":
      return subject.topics;
    default:
      // `readme`, and anything a later GitHub dialect adds, is not modelled.
      return undefined;
  }
}

export function includesLogin(
  logins: string[] | undefined,
  value: string,
  viewer: string | null | undefined,
): boolean {
  const wanted = resolveLogin(value, viewer);
  if (!wanted || !logins) return false;
  const lower = wanted.toLowerCase();
  return logins.some((login) => login.toLowerCase() === lower);
}

function testIs(value: string, subject: SearchSubject): boolean {
  switch (value) {
    case "open":
      return subject.state === "open";
    case "closed":
      // A merged pull request is closed too, as on GitHub.
      return subject.state === "closed" || subject.state === "merged";
    case "merged":
      return subject.state === "merged";
    case "unmerged":
      return subject.state === "closed";
    case "issue":
      return subject.kind === "issue";
    case "pr":
    case "pull":
      return subject.kind === "pull";
    case "draft":
      return subject.draft === true;
    default:
      return false;
  }
}

function testState(value: string, subject: SearchSubject): boolean {
  switch (value) {
    case "all":
      return true;
    case "open":
      return subject.state === "open";
    case "closed":
      return subject.state === "closed" || subject.state === "merged";
    case "merged":
      return subject.state === "merged";
    default:
      return false;
  }
}

/**
 * The raw truth of one clause, before negation. `undefined` means the subject cannot
 * answer the qualifier at all — the projection has no such field (a pull request has no
 * labels here) — and the caller treats that as "no match" whether or not the clause is
 * negated. Answering `true` for a negated clause on missing data would be the same
 * match-everything bug in a different direction.
 */
export function testClause(
  clause: SearchClause,
  subject: SearchSubject,
  options: MatchOptions,
): boolean | undefined {
  const value = clause.value.toLowerCase();
  switch (clause.qualifier) {
    case "is":
      return value === "issue" || value === "pr" || value === "pull"
        ? testIs(value, subject)
        : subject.state === undefined
          ? undefined
          : testIs(value, subject);
    case "state":
      if (value === "all") return true;
      return subject.state === undefined ? undefined : testState(value, subject);
    case "type":
      return value === "issue"
        ? subject.kind === "issue"
        : value === "pr" || value === "pull"
          ? subject.kind === "pull"
          : false;
    case "author": {
      if (subject.author === undefined) return undefined;
      const wanted = resolveLogin(clause.value, options.viewer);
      return wanted !== undefined && subject.author.toLowerCase() === wanted.toLowerCase();
    }
    case "assignee":
      return includesLogin(subject.assignees, clause.value, options.viewer);
    case "mentions":
      return includesLogin(subject.mentions, clause.value, options.viewer);
    case "review-requested":
      return includesLogin(subject.requestedReviewers, clause.value, options.viewer);
    case "reviewed-by":
      return includesLogin(subject.reviewedBy, clause.value, options.viewer);
    case "label":
      if (!subject.labels) return undefined;
      if (clause.value === "") return subject.labels.length > 0;
      return subject.labels.some((label) => label.toLowerCase() === value);
    case "topic":
      if (!subject.topics) return undefined;
      if (clause.value === "") return subject.topics.length > 0;
      return subject.topics.some((topic) => topic.toLowerCase() === value);
    case "milestone": {
      if (subject.milestone === undefined && subject.milestoneNumber === undefined) {
        return undefined;
      }
      const has =
        (subject.milestone !== undefined && subject.milestone !== "") ||
        (subject.milestoneNumber ?? 0) > 0;
      if (clause.value === "" || clause.value === "*") return has;
      if ((subject.milestone ?? "").toLowerCase() === value) return true;
      return (
        subject.milestoneNumber !== undefined && String(subject.milestoneNumber) === clause.value
      );
    }
    case "repo":
      return subject.repo === undefined ? undefined : subject.repo.toLowerCase() === value;
    case "archived": {
      // Nothing but `true`/`false` is an answer; anything else cannot be checked, and a
      // subject that cannot answer matches nothing rather than everything.
      if (subject.archived === undefined) return undefined;
      if (value === "true") return subject.archived;
      if (value === "false") return !subject.archived;
      return undefined;
    }
    case "org":
    case "user": {
      // The owner segment is the namespace. The projection does not record whether it
      // is a user or a group, so both spellings mean "owned by this namespace".
      const owner = subject.repo?.split("/")[0];
      return owner === undefined ? undefined : owner.toLowerCase() === value;
    }
    case "in":
    case "sort":
      return true;
  }
}
