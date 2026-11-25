import { rmSync } from "node:fs";

import { COMPOSE, DRILL_DIR, keep } from "./config";
import { docker } from "./docker";

// ── teardown ─────────────────────────────────────────────────────────────────

export async function cleanUp(): Promise<void> {
  for (const name of [
    "korrekt-ha-drill-restore-app",
    "korrekt-ha-drill-restore-db",
    "korrekt-ha-drill-schema-app",
    "korrekt-ha-drill-schema-db",
  ]) {
    await docker(["rm", "-f", name], { timeoutMs: 60_000 });
  }
  rmSync(DRILL_DIR, { recursive: true, force: true });
  if (!keep) await docker([...COMPOSE, "down", "-v", "--remove-orphans"], { timeoutMs: 180_000 });
}
