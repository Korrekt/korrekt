import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[], env: Record<string, string>) {
  const child = Bun.spawn(["bun", ...args], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

async function seed(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-backup-src-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir });
  await store.repositories.put(
    {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "Widgets",
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );
  await store.repo("acme/widgets").issues.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Survives a restore",
      body: "",
      state: "open",
      locked: false,
      author: { sub: "user-1", login: "octocat" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  await store.flush();
  await store.close();
  return dir;
}

describe("backup and restore rehearsal", () => {
  test("round-trips the review state and checks the manifest", async () => {
    const source = await seed();
    const backup = mkdtempSync(join(tmpdir(), "korrekt-backup-out-"));
    dirs.push(backup);
    const restored = mkdtempSync(join(tmpdir(), "korrekt-backup-restored-"));
    dirs.push(restored);

    const made = await run(["scripts/backup.ts", "--out", backup], {
      KORREKT_DATA_DIR: source,
    });
    expect(made.exitCode).toBe(0);
    expect(made.stdout).toContain("Backed up");

    const restoredRun = await run(
      ["scripts/restore.ts", "--from", backup, "--to", restored],
      { KORREKT_DATA_DIR: source },
    );
    expect(restoredRun.exitCode).toBe(0);

    const store = createJsonlStore({ dataDir: restored, lock: false });
    expect((await store.repositories.get("acme/widgets"))?.description).toBe("Widgets");
    expect((await store.repo("acme/widgets").issues.get("1"))?.title).toBe(
      "Survives a restore",
    );
    await store.close();
  });

  test("refuses a changed file instead of restoring it", async () => {
    const source = await seed();
    const backup = mkdtempSync(join(tmpdir(), "korrekt-backup-tamper-"));
    dirs.push(backup);
    const restored = mkdtempSync(join(tmpdir(), "korrekt-backup-tamper-out-"));
    dirs.push(restored);

    await run(["scripts/backup.ts", "--out", backup], { KORREKT_DATA_DIR: source });
    const manifest = JSON.parse(
      readFileSync(join(backup, "manifest.json"), "utf8"),
    ) as { files: Array<{ path: string }> };
    const file = manifest.files[0];
    expect(file).toBeDefined();
    writeFileSync(join(backup, "data", file?.path ?? ""), "tampered");

    const failed = await run(
      ["scripts/restore.ts", "--from", backup, "--to", restored],
      { KORREKT_DATA_DIR: source },
    );
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stderr).toContain("checksum mismatch");
  });
});
