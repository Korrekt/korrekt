import type { IconName } from "../icons";
import type { IssueSummary } from "../pages";
import type { PaletteRecord } from "./shell";

export function countBy<T>(rows: T[], key: (row: T) => string | undefined | null) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = key(row);
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { sensitivity: "base", numeric: true }),
  );
}

/**
 * Label names with their first colour, most-used first. The rail draws the mock's coloured
 * dot from the repository's own label colour rather than a fixed palette it does not have.
 */
export function tallyLabels(issues: IssueSummary[]) {
  const counts = new Map<string, { count: number; color: string }>();
  for (const issue of issues) {
    for (const label of issue.labels) {
      const entry = counts.get(label.name) ?? { count: 0, color: label.color };
      entry.count += 1;
      counts.set(label.name, entry);
    }
  }
  // Alphabetical, not by usage: a filter you scan is a filter you can find. The counts stay
  // in the row, so "which is used most" is still one glance away.
  return [...counts.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { sensitivity: "base", numeric: true }),
  );
}

export interface RailLabel {
  name: string;
  count: number;
  color: string;
}

/**
 * The rail's label rows, with scoped labels lifted under their scope.
 *
 * `Risk::High`, `Risk::Medium` and `Risk::Low` are one decision read three ways; flat, the
 * reader diffs the prefixes of nine rows to find that out. The rows still filter on the
 * full name — `Risk::High` is the label and `Risk` is not. A name with an empty half
 * (`::High`, `Risk::`) is not scoped at all: it is a name with a double colon in it, and
 * both the chip and the rail leave it whole.
 */
export function railLabels(tallies: Array<[string, { count: number; color: string }]>) {
  const plain: RailLabel[] = [];
  const scopes = new Map<string, Array<RailLabel & { value: string }>>();
  for (const [name, entry] of tallies) {
    const [scope, ...rest] = name.split("::");
    const value = rest.join("::");
    if (!scope || !value) {
      plain.push({ name, ...entry });
      continue;
    }
    scopes.set(scope, [...(scopes.get(scope) ?? []), { name, value, ...entry }]);
  }
  const groups = [...scopes.entries()]
    .map(([scope, rows]) => ({ scope, rows }))
    .sort((a, b) => a.scope.localeCompare(b.scope, undefined, { sensitivity: "base" }));
  return { plain, groups };
}

/** The framework's pill for a record; a draft pull is a state of its own in the mock. */
export function statePill(state: string, draft = false) {
  if (draft) return "pill pill--draft";
  if (state === "merged") return "pill pill--merged";
  if (state === "closed") return "pill pill--shut";
  return "pill pill--open";
}

export function stateWord(state: string, draft = false) {
  if (draft) return "Draft";
  if (state === "merged") return "Merged";
  if (state === "closed") return "Closed";
  return "Open";
}

/** The glyph in a `.crow`: colour carries the state, and the label says it in words too. */
export function stateGlyph(state: string): { class: string; name: IconName; label: string } {
  if (state === "merged") {
    return { class: "state state--merged state__icon", name: "merged", label: "Merged" };
  }
  if (state === "closed") {
    return { class: "state state--shut state__icon", name: "shut", label: "Closed" };
  }
  return { class: "state state--open state__icon", name: "open", label: "Open" };
}

/** A list row as the palette needs it: the record's own link, number, title and state. */
export function paletteRecord(props: {
  href: string;
  number: number;
  title: string;
  state: string;
  draft?: boolean;
}): PaletteRecord {
  const glyph = stateGlyph(props.state);
  return {
    href: props.href,
    number: props.number,
    title: props.title,
    hint: props.draft ? "draft" : props.state,
    glyph: props.draft ? { ...glyph, label: "Draft" } : glyph,
  };
}
