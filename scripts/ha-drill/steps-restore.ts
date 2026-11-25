import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  COMPOSE,
  DRILL_DIR,
  DrillFailure,
  ISSUE_TITLE,
  NETWORK,
  REPO,
  RESTORE_APP_PORT,
  RESTORE_DB_PORT,
  ROOT,
  current,
} from "./config";
import { containerId, docker, expectRunning, must, waitFor } from "./docker";
import { expectStatus, firstHealthy, request } from "./http";
import { seedTokenFromEnvOrMint } from "./steps-credentials";
import { waitForLeader } from "./store";

export async function restoreIntoFreshCluster(): Promise<string> {
  const source = await firstHealthy();

  // 1. Snapshot the live store from a replica that is still running.
  const backupStarted = Date.now();
  await must([
    ...COMPOSE,
    "exec",
    "-T",
    source,
    "bun",
    "scripts/backup.ts",
    "--out",
    "/data/ha-drill-snapshot",
  ]);
  const snapshotTakenAt = Date.now();
  rmSync(DRILL_DIR, { recursive: true, force: true });
  // The directory must exist and be ours before `docker cp` fills it: otherwise Docker
  // creates both levels as root, and neither the copy nor this run's cleanup can remove
  // it afterwards. Copying the *contents* keeps every later unlink possible.
  const snapshotDir = join(DRILL_DIR, "snapshot");
  mkdirSync(snapshotDir, { recursive: true });
  const id = await containerId(source);
  await must(["cp", `${id}:/data/ha-drill-snapshot/.`, snapshotDir]);

  // 2. A fresh, empty rqlite node. Published on loopback only, for the drill.
  await must(["rm", "-f", "korrekt-ha-drill-restore-db"]);
  await must([
    "run",
    "-d",
    "--name",
    "korrekt-ha-drill-restore-db",
    "--network",
    NETWORK,
    "--network-alias",
    "drill-restore",
    "-p",
    `127.0.0.1:${RESTORE_DB_PORT}:4001`,
    // No `rqlited` and no data directory: the image's entrypoint supplies both, and a
    // positional path would be read as a second argument to it.
    "rqlite/rqlite:10.7.4",
    "-node-id",
    "1",
    "-http-addr",
    "0.0.0.0:4001",
    "-raft-addr",
    "0.0.0.0:4002",
  ]);
  await expectRunning("korrekt-ha-drill-restore-db");
  await waitForLeader(`http://127.0.0.1:${RESTORE_DB_PORT}`);

  // 3. Verify and load the snapshot into it.
  const restored = await docker(
    [
      "run",
      "--rm",
      "--network",
      NETWORK,
      "-v",
      `${snapshotDir}:/snapshot:ro`,
      // The replicas run the checkout; these one-offs must too, or they measure the
      // image's baked copy of the code instead of the tree under test.
      "-v",
      `${ROOT}src:/app/src:ro`,
      "-v",
      `${ROOT}scripts:/app/scripts:ro`,
      "korrekt-ha-app:0.1",
      "bun",
      "scripts/restore.ts",
      "--from",
      "/snapshot",
      "--load",
      `http://drill-restore:4001`,
    ],
    { timeoutMs: 180_000 },
  );
  if (restored.code !== 0) {
    const logs = await docker(["logs", "--tail", "30", "korrekt-ha-drill-restore-db"]);
    throw new DrillFailure(
      current,
      `restore refused or failed: ${restored.stdout.slice(-400)}${restored.stderr.slice(-400)}` +
        `\n--- rqlite log ---\n${`${logs.stdout}${logs.stderr}`.trim().slice(-1200)}`,
    );
  }

  // 4. An app over the restored store, read back through the API.
  await must(["rm", "-f", "korrekt-ha-drill-restore-app"]);
  await must([
    "run",
    "-d",
    "--name",
    "korrekt-ha-drill-restore-app",
    "--network",
    NETWORK,
    "-p",
    `127.0.0.1:${RESTORE_APP_PORT}:3000`,
    "-e",
    "KORREKT_INSTANCE=restore",
    "-e",
    "KORREKT_STORE_URL=http://drill-restore:4001",
    "-e",
    "KORREKT_TOKEN_SECRET=ha-drill-not-a-secret",
    "-e",
    "KORREKT_SESSION_SECRET=ha-drill-not-a-secret",
    "-e",
    "KORREKT_DATA_DIR=/data",
    "-e",
    "KORREKT_PUBLIC_URL=http://github.localhost:18080",
    "-e",
    "KORREKT_API_HOST=api.github.localhost",
    "-e",
    "ENROUTE_GRPC=enroute:50051",
    "-e",
    "ENROUTE_HOOKS_URL=http://proxy/api/enroute/hooks",
    "-e",
    "ENROUTE_HOOK_PUBKEY=/keys/hooks-signing-key.pub.pem",
    "-v",
    `${ROOT}src:/app/src:ro`,
    "-v",
    `${ROOT}scripts:/app/scripts:ro`,
    "-v",
    `${ROOT}docs:/app/docs:ro`,
    "korrekt-ha-app:0.1",
    "bun",
    "src/index.ts",
  ]);
  await expectRunning("korrekt-ha-drill-restore-app");

  const base = `http://127.0.0.1:${RESTORE_APP_PORT}`;
  await waitFor(
    "the restored app to answer /healthz",
    async () => {
      try {
        return (await request(`${base}/healthz`, { timeoutMs: 3_000 })).status === 200;
      } catch {
        return false;
      }
    },
    90_000,
    1_000,
  );

  const token = await seedTokenFromEnvOrMint(source);
  const repo = expectStatus(
    await request<{ full_name?: string }>(`${base}/api/v3/repos/${REPO}`, { token }),
    200,
    `reading ${REPO} from the restored store`,
  );
  if (repo.full_name !== REPO) {
    throw new DrillFailure(current, `the restored store answered ${String(repo.full_name)}`);
  }
  const issues = expectStatus(
    await request<Array<{ title: string }>>(
      `${base}/api/v3/repos/${REPO}/issues?state=all&per_page=100`,
      { token },
    ),
    200,
    "reading issues from the restored store",
  );
  const probe = issues.find((issue) => issue.title === ISSUE_TITLE);
  if (!probe) {
    throw new DrillFailure(current, `the restored store does not contain "${ISSUE_TITLE}"`);
  }

  const restoreMs = Date.now() - snapshotTakenAt;
  return (
    `${REPO} and "${ISSUE_TITLE}" were read back from a fresh rqlite node; ` +
    `snapshot to serving in ${(restoreMs / 1000).toFixed(1)}s`
  );
}
