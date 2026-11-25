export const SEARCH_QUALIFIERS = [
  "is",
  "state",
  "author",
  "assignee",
  "mentions",
  "review-requested",
  "reviewed-by",
  "label",
  "milestone",
  // GitHub's repository qualifier is `topic:`, singular, even though a repository has a
  // list of them — and that is what `gh search repos --topic` sends.
  "topic",
  "repo",
  "archived",
  "org",
  "user",
  "type",
  "sort",
  "in",
] as const;

export type SearchQualifier = (typeof SEARCH_QUALIFIERS)[number];

const QUALIFIER_NAMES: ReadonlySet<string> = new Set(SEARCH_QUALIFIERS);

export function isSearchQualifier(name: string): name is SearchQualifier {
  return QUALIFIER_NAMES.has(name);
}
