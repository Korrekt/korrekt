/** The URLs a source is reached at, its limits, and the primitives its payloads are read with. */

import type { SourceUser } from "./types";

/**
 * The smart-HTTP URL for the same repository. Enroute performs the fetch, so this is the
 * one URL in the importer that is not the API: it is stripped of the API suffix and given
 * the `.git` ending a Git server expects.
 */
export function gitUrlFrom(apiBase: string, fullName: string): string {
  const url = new URL(apiBase);
  url.pathname = url.pathname.replace(/\/api\/(v1|v3)$/, "");
  if (url.hostname === "api.github.com") url.hostname = "github.com";
  return `${url.toString().replace(/\/$/, "")}/${fullName}.git`;
}

/**
 * The identity the ledger keys a source object by.
 *
 * The API root is not enough: Forgejo ids are per repository, so two repositories on one
 * instance would share `(api root, issue, 42)`. The repository's own URL is the narrowest
 * base that is still legible to the operator reading the ledger.
 */
export function repositoryBaseFrom(apiBase: string, fullName: string): string {
  return gitUrlFrom(apiBase, fullName).replace(/\.git$/, "");
}

export class SourceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SourceError";
  }
}

/** How many rows one page asks for. Sent as both `limit` (Forgejo) and `per_page` (GitHub). */
export const PAGE_SIZE = 50;
/** A source with more pages than this is not a source this importer should hammer. */
export const MAX_PAGES = 2000;
/** One page, not the whole import: a source that stops answering fails this page. */
export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * One asset transfer, not one request header. A release asset can be hundreds of megabytes
 * and a short timeout would report a slow network as a broken source.
 */
export const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/**
 * The API root for a repository URL.
 *
 * A Forgejo/Gitea deployment serves the API under `/api/v1` and its web URL carries no
 * hint of it. GitHub's public API is a different host, and Enterprise uses `/api/v3`.
 * Accepting all three without probing means a wrong URL fails with a legible 404 instead
 * of the client guessing which product it is talking to.
 */
export function apiBaseFrom(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SourceError(`--from "${input}" is not a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SourceError(`--from must be http or https, not ${url.protocol}`);
  }
  url.search = "";
  url.hash = "";
  const path = url.pathname.replace(/\/+$/, "");

  if (/\/api\/(v1|v3)$/.test(path)) url.pathname = path;
  else if (url.hostname === "api.github.com") url.pathname = path;
  else if (url.hostname === "github.com") {
    url.hostname = "api.github.com";
    url.pathname = "";
  } else url.pathname = `${path}/api/v1`;

  return url.toString().replace(/\/$/, "");
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function count(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

/** ISO timestamps from either product, in Unix seconds. Unparseable means unknown. */
export function time(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const seconds = value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
    return seconds > 0 ? seconds : undefined;
  }
  if (typeof value !== "string" || value === "") return undefined;
  const parsed = Date.parse(value);
  // Forgejo serialises an unset Go time as 0001-01-01T00:00:00Z, which parses to a large
  // negative number. Treating that as a real close or merge time would invent history.
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : undefined;
}

export function user(value: unknown): SourceUser | undefined {
  const raw = object(value);
  const login = raw ? text(raw.login) : "";
  return login ? { login } : undefined;
}

export function users(value: unknown): SourceUser[] {
  if (!Array.isArray(value)) return [];
  return value.map(user).filter((entry): entry is SourceUser => entry !== undefined);
}

export function labelNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => text(object(entry)?.name)).filter((name) => name !== "");
}

export function milestoneNumber(value: unknown): number | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  return count(raw.number);
}
