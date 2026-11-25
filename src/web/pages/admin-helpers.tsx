import type { AdminOverview } from "./admin-types";

/** D7's two triggers to reconsider a database, in the units the panel shows them. */
export const RECORDS_WARNING = 100_000;

export const DATA_DIR_WARNING = 1024 ** 3;

/** `1 234`, grouped by a narrow no-break space so a count cannot wrap between groups. */
export function grouped(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202F");
}

/** `1.4 GiB`, not `1503238553`. */
export function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${grouped(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${units[unit] ?? "B"}`;
}

/** Uptime in the coarsest unit that still says something: `3d 4h`, `12m`. */
export function uptimeLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3600);
  const days = Math.floor(hours / 24);
  return days > 0 ? `${days}d ${hours % 24}h` : `${hours}h ${Math.floor((seconds % 3600) / 60)}m`;
}

/**
 * `RelativeTime` reads milliseconds and the store writes seconds; a string is already a
 * date. Guessing the unit wrong turns a timestamp into 1970, so it is decided once.
 */
export function stampValue(value: string | number | null | undefined): string | number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  return value;
}

/** Three names and a count: a table cell is not the place to unfold a whole roster. */
export function someNames(names: string[]): string {
  if (names.length === 0) return "—";
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

/** "1 repository", "2 repositories" — a sentence an operator reads is not a template. */
export function plural(count: number, one: string, many: string): string {
  return `${grouped(count)} ${count === 1 ? one : many}`;
}

/**
 * Drift between the registry and the store, said in words: "3 versus 4" leaves an
 * operator to work out which side is short and what that costs them.
 */
export function registryDrift(overview: AdminOverview): string[] {
  const drift: string[] = [];
  const counts = overview.counts;
  if (overview.registry.repositories !== counts.repositories) {
    drift.push(
      `The store holds ${grouped(counts.repositories)} repositories and the registry lists ${grouped(overview.registry.repositories)}.`,
    );
  }
  if (overview.registry.missing_from_git.length > 0) {
    drift.push(
      `The store knows ${plural(overview.registry.missing_from_git.length, "repository", "repositories")} the registry does not list (${someNames(overview.registry.missing_from_git)}): a push to any of them is refused until the registry catches up.`,
    );
  }
  if (overview.registry.missing_from_store.length > 0) {
    drift.push(
      `The registry lists ${plural(overview.registry.missing_from_store.length, "repository", "repositories")} the store has no record of (${someNames(overview.registry.missing_from_store)}): pushes are refused, because a push may not create a repository (D11).`,
    );
  }
  return drift;
}
