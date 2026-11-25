/** Who may read a repository (0073), and the one place that question is answered. */

/**
 * Who may read a repository (0073): the world, any signed-in account on this instance,
 * the owning group, or only the people it was granted to.
 */
export type Visibility = "public" | "internal" | "organisation" | "private";

/** Narrowest last; the order is the ladder, not an alphabetical accident. */
export const VISIBILITIES: readonly Visibility[] = [
  "public",
  "internal",
  "organisation",
  "private",
];

export const VISIBILITY_LABELS: Record<Visibility, string> = {
  public: "Public",
  internal: "Internal",
  organisation: "Organisation",
  private: "Private",
};

export function isVisibility(value: unknown): value is Visibility {
  return typeof value === "string" && (VISIBILITIES as readonly string[]).includes(value);
}

/**
 * The one place a record's visibility is decided. Records written before 0073 carry only
 * `private`, where true meant "the owning group can read it" — which is `organisation`
 * now — so an upgrade changes nobody's access.
 */
export function visibilityOf(record: { visibility?: Visibility; private?: boolean }): Visibility {
  if (isVisibility(record.visibility)) return record.visibility;
  return record.private === false ? "public" : "organisation";
}
