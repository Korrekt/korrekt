/** The content each demo branch commits. */

export const HOOK_RETRIES = `import type { HookOutcome } from "./hooks";

export interface RetryPolicy {
  attempts: number;
  baseMs: number;
  maxMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { attempts: 3, baseMs: 40, maxMs: 400 };

export async function withRetry<T>(
  work: () => Promise<T>,
  policy: RetryPolicy = DEFAULT_RETRY,
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < policy.attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      last = error;
      const wait = Math.min(policy.maxMs, policy.baseMs * 2 ** attempt);
      await Bun.sleep(wait);
    }
  }
  throw last;
}

export function stillFailsClosed(outcome: HookOutcome): boolean {
  return !outcome.allow;
}
`;

export const METRICS = `export interface HookSample {
  hook: string;
  ms: number;
}

const samples: HookSample[] = [];

export function recordHook(hook: string, ms: number): void {
  samples.push({ hook, ms });
}

export function hookLatency(): Record<string, { count: number; totalMs: number }> {
  const answer: Record<string, { count: number; totalMs: number }> = {};
  for (const sample of samples) {
    const row = (answer[sample.hook] ??= { count: 0, totalMs: 0 });
    row.count += 1;
    row.totalMs += sample.ms;
  }
  return answer;
}
`;

export const OBJECT_HEALTH = `export interface Health {
  ok: boolean;
  detail: string;
}

export async function probeObjectStore(read: () => Promise<string>): Promise<Health> {
  try {
    const digest = await read();
    return digest === "object-store: readable"
      ? { ok: true, detail: "the bucket answers a read" }
      : { ok: false, detail: "the bucket answered with an unexpected object" };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}
`;

export const PACK = `export interface PackRequest {
  haves: number;
  wants: number;
}

export function needsAck(request: PackRequest): boolean {
  return request.haves === 0 && request.wants > 0;
}

export function ackFor(request: PackRequest): string | undefined {
  return needsAck(request) ? "ACK 0000000000000000000000000000000000000000" : undefined;
}
`;

export const REFLOG = `export interface ReflogRow {
  oldId: string;
  newId: string;
  parent?: string;
}

export function compact(rows: ReflogRow[]): ReflogRow[] {
  return rows.map((row) => ({ ...row, parent: row.parent ?? row.oldId }));
}
`;

export const REFS_UI = `export interface RefGroup {
  label: string;
  prefix: string;
}

export const GROUPS: RefGroup[] = [
  { label: "Branches", prefix: "refs/heads/" },
  { label: "Tags", prefix: "refs/tags/" },
  { label: "Proposals", prefix: "refs/heads/pr/" },
];

export function groupFor(name: string): string {
  return GROUPS.find((group) => name.startsWith(group.prefix))?.label ?? "Other";
}
`;
