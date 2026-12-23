import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LeasedJob } from "../../src/runner/api";

// The runner's config exits when it has no credential, so this file hands it one before
// importing anything that reaches it.
const scratch = mkdtempSync(join(tmpdir(), "korrekt-runner-workspace-"));
const previous = {
  token: process.env.KORREKT_RUNNER_TOKEN,
  root: process.env.KORREKT_RUNNER_WORKSPACE_ROOT,
  path: process.env.PATH,
  log: process.env.DOCKER_LOG,
};
process.env.KORREKT_RUNNER_TOKEN = "test-token";
process.env.KORREKT_RUNNER_WORKSPACE_ROOT = scratch;

const { cleanupArgs, newWorkspaceDir, removeWorkspace, stepArgs } =
  await import("../../src/runner/workspace");

afterAll(() => {
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  restore("KORREKT_RUNNER_TOKEN", previous.token);
  restore("KORREKT_RUNNER_WORKSPACE_ROOT", previous.root);
  restore("PATH", previous.path);
  restore("DOCKER_LOG", previous.log);
  rmSync(scratch, { recursive: true, force: true });
});

const job: LeasedJob = {
  id: "job-1",
  name: "test",
  image: "oven/bun:1",
  steps: [{ run: "bun test" }],
  env: { FOO: "bar" },
  timeout_seconds: 60,
  artifacts: [],
  sha: "a".repeat(40),
  ref: "refs/heads/main",
};

/** A `docker` that records its arguments and exits as told, so no daemon is touched. */
function fakeDocker(exitCode: number): string {
  const bin = join(scratch, "bin");
  const log = join(scratch, "docker.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "$DOCKER_LOG"\nexit ${exitCode}\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  process.env.PATH = `${bin}:${previous.path ?? ""}`;
  process.env.DOCKER_LOG = log;
  return log;
}

describe("the runner workspace", () => {
  test("a workspace is made under the configured root", async () => {
    const workspace = await newWorkspaceDir();
    // The path a step mounts has to be the one the host daemon resolves (#20).
    expect(workspace.startsWith(scratch)).toBe(true);
    expect(existsSync(workspace)).toBe(true);
    rmSync(workspace, { recursive: true, force: true });
  });

  test("a step mounts the workspace at its own path, not a copy", () => {
    const workspace = join(scratch, "job-abc");
    const args = stepArgs("acme/widgets", job, job.steps[0]!, workspace, "cap");
    const mounted = args.indexOf("-v");
    expect(mounted).toBeGreaterThan(-1);
    expect(args[mounted + 1]).toBe(`${workspace}:/workspace`);
    expect(args).toContain("-w");
    expect(args[args.indexOf("-w") + 1]).toBe("/workspace");
    // The daemon resolves that path outside the worker, so it has to be the same string.
    expect(args).toContain("KORREKT_CAPABILITY=cap");
    expect(args).toContain("CI=true");
  });

  test("cleanup empties the workspace as root inside a container", () => {
    const workspace = join(scratch, "job-abc");
    const args = cleanupArgs(workspace, "oven/bun:1");
    expect(args).toContain("--user");
    expect(args[args.indexOf("--user") + 1]).toBe("0:0");
    expect(args[args.indexOf("-v") + 1]).toBe(`${workspace}:/workspace`);
    // `rm -rf` as uid 10001 stops at a root-owned subdirectory; root does not (#20).
    expect(args).toContain("oven/bun:1");
    expect(args.at(-1)).toContain("rm -rf /workspace/");
  });

  test("removing a workspace runs that container and leaves nothing behind", async () => {
    const log = fakeDocker(0);
    const workspace = await newWorkspaceDir();
    writeFileSync(join(workspace, "artifact.txt"), "left by a step");

    const problem = await removeWorkspace(workspace, job.image);

    expect(problem).toBeUndefined();
    expect(existsSync(workspace)).toBe(false);
    const recorded = await Bun.file(log).text();
    expect(recorded.trim().split("\n")).toEqual(cleanupArgs(workspace, job.image));
  });

  test("a workspace that could not be removed is reported, not swallowed", async () => {
    fakeDocker(1);
    // No filesystem can remove this path, so the failure has to come back as a sentence.
    const stuck = join(scratch, "a".repeat(300), "b".repeat(300));

    const problem = await removeWorkspace(stuck, job.image);

    expect(problem).toContain("could not remove");
  });
});
