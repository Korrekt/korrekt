import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePipeline } from "../../src/ci/config";
import { createRun } from "../../src/ci/queue";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";

export const NOW = 1_700_000_000;
export const TOKEN_SECRET = "runs-token-secret";
/** The commit `start()` and the fake Enroute agree on. */
export const SHA = "a".repeat(40);

export function token(): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}
export const dirs: string[] = [];

export function repo() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false }).repo("acme/widgets");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export const pipeline = (jobs: string[]) => {
  const parsed = parsePipeline(
    [
      "jobs:",
      ...jobs.flatMap((id) => [
        `  ${id}:`,
        "    image: alpine:3.20",
        "    steps:",
        `      - run: echo ${id}`,
      ]),
    ].join("\n"),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.pipeline;
};

export async function start(store: ReturnType<typeof repo>, needs = false) {
  const parsed = needs
    ? parsePipeline(
        [
          "jobs:",
          "  build:",
          "    steps:",
          "      - run: echo build",
          "  after:",
          "    needs: [build]",
          "    steps:",
          "      - run: echo after",
        ].join("\n"),
      )
    : { ok: true as const, pipeline: pipeline(["build"]) };
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return createRun(store, {
    repo: "acme/widgets",
    sha: "a".repeat(40),
    ref: "refs/heads/main",
    event: "push",
    pipeline: parsed.pipeline,
    createdBy: "octocat",
    now: NOW,
  });
}
