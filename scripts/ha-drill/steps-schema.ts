import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";

import { DrillFailure, NETWORK, ROOT, SCHEMA_DB_PORT, current } from "./config";
import { docker, expectRunning, must } from "./docker";
import { waitForLeader } from "./store";

export async function schemaAheadRefuses(): Promise<string> {
  await must(["rm", "-f", "korrekt-ha-drill-schema-db"]);
  await must([
    "run",
    "-d",
    "--name",
    "korrekt-ha-drill-schema-db",
    "--network",
    NETWORK,
    "--network-alias",
    "drill-schema",
    "-p",
    `127.0.0.1:${SCHEMA_DB_PORT}:4001`,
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
  await expectRunning("korrekt-ha-drill-schema-db");
  const base = `http://127.0.0.1:${SCHEMA_DB_PORT}`;
  await waitForLeader(base);

  // The version that is ahead of the binary is derived, not typed: a hardcoded 7 made
  // this step pass only while the tree was at schema 6, and then fail as a table error
  // instead of the mismatch it is meant to prove.
  const future = EXPECTED_SCHEMA_VERSION + 1;
  const written = await fetch(`${base}/db/execute`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([
      [
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)",
      ],
      [
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (${future}, 'from-the-future', 0)`,
      ],
    ]),
    signal: AbortSignal.timeout(10_000),
  });
  if (!written.ok)
    throw new DrillFailure(current, `could not write the future schema: ${written.status}`);

  const app = await docker(
    [
      "run",
      "--rm",
      "--name",
      "korrekt-ha-drill-schema-app",
      "--network",
      NETWORK,
      "-e",
      "KORREKT_STORE_URL=http://drill-schema:4001",
      "-e",
      "KORREKT_DATA_DIR=/data",
      "-v",
      `${ROOT}src:/app/src:ro`,
      "korrekt-ha-app:0.1",
      "bun",
      "src/index.ts",
    ],
    { timeoutMs: 60_000 },
  );

  const output = `${app.stdout}\n${app.stderr}`;
  if (app.code === 0) {
    throw new DrillFailure(current, "a replica ahead of the store exited successfully");
  }
  if (!/refusing to serve/i.test(output) || !new RegExp(`"found":${future}`).test(output)) {
    throw new DrillFailure(
      current,
      `the schema mismatch was not reported as expected: ${output.slice(-400)}`,
    );
  }
  if (/listening/.test(output)) {
    throw new DrillFailure(current, "the replica opened its listener before refusing");
  }
  return `a binary speaking schema ${EXPECTED_SCHEMA_VERSION} against a schema-${future} store exited ${app.code} without listening`;
}
