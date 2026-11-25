import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPushTrigger } from "../../src/ci/trigger";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import { NOW, TOKEN_SECRET, dirs } from "./fixtures";

describe("the push trigger", () => {
  async function depsWith(ci: string | undefined) {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-push-"));
    dirs.push(dir);
    const store = createJsonlStore({ dataDir: dir, lock: false });
    await store.repositories.put(
      {
        id: "acme/widgets",
        key: "acme/widgets",
        description: "",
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

    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listTree(_key: string, id: string) {
        if (ci === undefined) return { entries: [] };
        return id === "a".repeat(40)
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(ci ?? "") };
      },
    } as unknown as EnrouteClient;

    return {
      store,
      deps: {
        enroute,
        store,
        registry: {
          keys: () => ["acme/widgets"],
          has: () => true,
          ready: () => true,
          noteDeleted: () => {},
          noteCreated: () => {},
        } as never,
        publicUrl: "http://github.localhost",
        apiBaseUrl: "http://github.localhost/api/v3",
        ghesVersion: "3.13.0",
        tokenSecret: TOKEN_SECRET,
        now: () => NOW,
      } as ApiDeps,
    };
  }

  test("a push queues a run for the pushed commit", async () => {
    const { store, deps } = await depsWith("jobs:\n  build:\n    steps:\n      - run: echo hi\n");
    await createPushTrigger(deps)({
      repoKey: "acme/widgets",
      ref: "refs/heads/main",
      after: "a".repeat(40),
    });

    const runs = await store.repo("acme/widgets").runs.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.sha).toBe("a".repeat(40));
    expect(runs[0]!.event).toBe("push");
    expect(await store.repo("acme/widgets").jobs.list()).toHaveLength(1);
  });

  test("nothing is queued for a branch push with no pipeline", async () => {
    const { store, deps } = await depsWith(undefined);
    await createPushTrigger(deps)({
      repoKey: "acme/widgets",
      ref: "refs/heads/main",
      after: "a".repeat(40),
    });
    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a tag, a deleted branch and a broken pipeline are all ignored", async () => {
    const { store, deps } = await depsWith("jobs:\n  build:\n    image: alpine\n    typo: yes\n");
    const trigger = createPushTrigger(deps);

    await trigger({ repoKey: "acme/widgets", ref: "refs/tags/v1", after: "a".repeat(40) });
    await trigger({ repoKey: "acme/widgets", ref: "refs/heads/main" });
    // A pipeline with an unknown key is refused rather than half-run.
    await trigger({ repoKey: "acme/widgets", ref: "refs/heads/main", after: "a".repeat(40) });

    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a read failure never propagates: the push has already happened", async () => {
    const { store, deps } = await depsWith("jobs: {}");
    deps.enroute.listTree = async () => {
      throw new Error("enroute is down");
    };

    await expect(
      createPushTrigger(deps)({
        repoKey: "acme/widgets",
        ref: "refs/heads/main",
        after: "a".repeat(40),
      }),
    ).resolves.toBeUndefined();
    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });
});
