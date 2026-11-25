/**
 * The multi-replica drill, opt-in with KORREKT_HA=1 (the same convention as
 * KORREKT_INTEGRATION). It drives real containers through `scripts/ha-drill.ts`, because
 * the promises it checks — the proxy spreading requests, a killed replica's webhook
 * settling once, a merge lease surviving its holder, a snapshot restored into a fresh
 * cluster, a killed store leader replaced without losing a write — are properties of the
 * deployment and not of any function in this repository.
 *
 * `KORREKT_HA_KEEP=1` leaves the stack up afterwards for inspection.
 *
 * **What it does not prove**, and what must never be reported as survivable: losing two
 * of three voters (there is no quorum, so the store is unavailable until a node returns),
 * a whole-cluster outage, the loss of a data directory in place (the snapshot drill
 * restores into a fresh node; it does not survive a lost volume), and split-brain under a
 * network partition — the three voters share one Docker network, and killing a container
 * is not a partition. Enroute availability, SSO, mail and a CI worker are outside it too.
 * `docs/admin/operations.md` states the same scope for operators; the two must not drift.
 */

import { describe, expect, test } from "bun:test";

const enabled = process.env.KORREKT_HA === "1";

interface Summary {
  ok: boolean;
  steps: Array<{ name: string; ok: boolean; detail: string }>;
}

describe.skipIf(!enabled)("the HA drill", () => {
  test("every promise is proven against real containers", async () => {
    const keep = process.env.KORREKT_HA_KEEP === "1";
    const child = Bun.spawn(["bun", "scripts/ha-drill.ts", "--json", ...(keep ? ["--keep"] : [])], {
      cwd: new URL("..", import.meta.url).pathname,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    const line = stdout
      .split("\n")
      .reverse()
      .find((candidate) => candidate.trim().startsWith("{"));
    expect(line, `the drill printed no summary.\n${stdout}\n${stderr}`).toBeDefined();
    const summary = JSON.parse(line as string) as Summary;

    if (code !== 0) {
      const failed = summary.steps.filter((step) => !step.ok);
      throw new Error(
        `the HA drill failed:\n${failed.map((step) => `- ${step.name}: ${step.detail}`).join("\n")}`,
      );
    }
    expect(summary.ok).toBe(true);
    expect(summary.steps.length).toBeGreaterThanOrEqual(9);
  }, 600_000);
});
