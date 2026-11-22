/**
 * Row density (design framework, "Decisions locked"): dense 36px rows by default,
 * comfortable 44px as a setting. The choice is a display preference, so it lives in a
 * cookie like the theme does and needs no account.
 *
 * The framework states the setting; the product owns the switch. Nothing here touches a
 * token — the comfortable rules in app.css only raise the heights the framework set.
 */
export type Density = "dense" | "comfortable";

export const DENSITY_COOKIE = "korrekt_density";

/**
 * Absent or unrecognised means dense: a cookie can be edited, and the console's dense
 * rows are the default the framework chose. An unknown value is not an error here — the
 * page still has to render.
 */
export function parseDensity(value: string | undefined): Density {
  return value === "comfortable" ? "comfortable" : "dense";
}

/** The choice a form submits, so a reload lands in the other density. */
export function otherDensity(value: Density): Density {
  return value === "comfortable" ? "dense" : "comfortable";
}
