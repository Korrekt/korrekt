import { log } from "../../../lib/logger";

import { type ApiDeps } from "./deps";

export function iso(seconds: number | undefined): string {
  return new Date((seconds ?? 0) * 1000).toISOString();
}

/**
 * `iso` for webhook deliveries, which were written with a millisecond clock until that
 * was fixed. Reading them back as seconds put the delivery log in the year 58857; this
 * recognises the old shape instead of leaving a page of nonsense dates behind.
 */
export function isoDelivery(when: number): string {
  return iso(when > 100_000_000_000 ? Math.floor(when / 1000) : when);
}

export function numericId(value: string): number {
  const hex = new Bun.CryptoHasher("sha256").update(value).digest("hex");
  return Number.parseInt(hex.slice(0, 8), 16) % 2_000_000_000;
}

export function nodeId(kind: string, id: string | number): string {
  return new TextEncoder().encode(`${kind}${id}`).toBase64();
}

/** Hash-qualified when the person uploaded one, so a new face is a new URL. */
export async function avatarUrl(deps: ApiDeps, login: string): Promise<string> {
  const record = await deps.store.avatars?.get(login);
  return htmlUrl(deps, `/avatars/${login}${record ? `?v=${record.hash}` : ""}`);
}

export function apiUrl(deps: ApiDeps, path: string): string {
  return `${deps.apiBaseUrl}${path}`;
}

export function htmlUrl(deps: ApiDeps, path: string): string {
  return `${deps.publicUrl}${path}`;
}
