import { join } from "node:path";

// This module lives one level below `scripts/`, so the repository root is two levels up.
export const ROOT = new URL("../..", import.meta.url).pathname;

export const COMPOSE = ["compose", "-f", "compose.yaml", "-f", "compose.ha.yaml"];

const PROJECT = "korrekt-ha";

export const NETWORK = `${PROJECT}_default`;

export const PROXY = "http://127.0.0.1:18080";

export const RECEIVER_PORT = Number(process.env.KORREKT_HA_WEBHOOK_PORT ?? 19_099);

export const RECEIVER_URL = `http://host.docker.internal:${RECEIVER_PORT}/hook`;

export const SCHEMA_DB_PORT = 14_101;

export const RESTORE_DB_PORT = 14_102;

export const RESTORE_APP_PORT = 13_000;

export const MERGE_TTL_SECONDS = 30;

export const DRILL_DIR = join(ROOT, ".ha-drill");

export const REPO = "drill/demo";

export const ISSUE_TITLE = "HA drill restore probe";

export const APP_SERVICES = ["app-1", "app-2", "app-3"] as const;

export const args = process.argv.slice(2);

export const keep = args.includes("--keep");

export const json = args.includes("--json");

/** `--only restore,schema` re-runs named steps against a stack that is already seeded. */
const onlyIndex = args.indexOf("--only");

export const only =
  onlyIndex === -1 ? undefined : (args[onlyIndex + 1] ?? "").split(",").filter(Boolean);

export function wanted(name: string): boolean {
  return only === undefined || only.some((needle) => name.includes(needle));
}

interface Step {
  name: string;
  ok: boolean;
  detail: string;
}

export class DrillFailure extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
    this.name = "DrillFailure";
  }
}

export const steps: Step[] = [];

export let current = "start";

/** A step outside `step()` (the seed) names itself; readers see the live binding. */
export function setCurrent(name: string): void {
  current = name;
}

export function record(name: string, detail: string): void {
  steps.push({ name, ok: true, detail });
  if (!json) console.log(`  ok  ${name} — ${detail}`);
}

export function note(message: string): void {
  if (!json) console.log(message);
}

export async function step(name: string, run: () => Promise<string>): Promise<void> {
  current = name;
  if (!json) console.log(`\n▸ ${name}`);
  const began = performance.now();
  const detail = await run();
  record(name, `${detail} (${Math.round(performance.now() - began)}ms)`);
}
