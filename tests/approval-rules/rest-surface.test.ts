import { describe, expect, test } from "bun:test";

import { Hono } from "hono";
import { registerApprovalRuleRoutes, type ApprovalRuleDeps } from "../../src/api/v3/approval-rules";
import type { ApiEnv } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createApprovalRuleStore } from "../../src/policy/approval-rules";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { sqliteDriver } from "../../src/store/sql";
import type { UserRecord } from "../../src/store/types";
import { BASE, HEAD, NOW, TEAMS, jsonlStore } from "./fixtures";

describe("the REST surface", () => {
  function claims(login: string) {
    return {
      sub: `user-${login}`,
      login,
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: `j-${login}`,
    };
  }

  async function harness() {
    const driver = sqliteDriver();
    const migrations = loadMigrations().filter((migration) => migration.version <= 2);
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: 2,
      migrations,
      waitMs: 100,
    });
    const approvalRules = createApprovalRuleStore({ driver, now: () => NOW });

    const store = jsonlStore();
    await store.users.put(
      { id: "alice", version: 1, login: "alice", updatedAt: NOW } as UserRecord,
      0,
    );
    await store.teams.put(TEAMS.get("acme/frontend")!, 0);
    const repo = store.repo("acme/widgets");
    await repo.pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: HEAD,
        baseRef: "main",
        baseSha: BASE,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const deps: ApprovalRuleDeps = {
      enroute: {
        async getRepository(key: string) {
          return {
            key,
            defaultBranch: "refs/heads/main",
            lastPush: NOW,
            objectFormat: "sha1" as const,
          };
        },
        async findMergeBases() {
          return { baseCommitIds: [BASE] };
        },
        async diffCommit() {
          return { changes: [{ path: "tofu/frontend/app.tsx" }], truncated: false };
        },
      } as unknown as EnrouteClient,
      store,
      registry: {
        ready: () => true,
        has: () => true,
        keys: () => ["acme/widgets"],
        refresh: async () => {},
        start: () => {},
        stop: () => {},
        noteCreated: () => {},
        noteDeleted: () => {},
        lastError: () => undefined,
      },
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://api.github.localhost",
      ghesVersion: "3.13.0",
      tokenSecret: "test-secret",
      now: () => NOW,
      approvalRules,
    };

    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      c.set("claims", claims("alice"));
      c.set("access", {
        login: "alice",
        admin: true,
        writes: new Set<string>(),
        adminGroups: new Set<string>(),
        reads: new Set<string>(),
        repoWrites: new Set<string>(),
        repoAdmins: new Set<string>(),
        repoReads: new Set<string>(),
      });
      await next();
    });
    registerApprovalRuleRoutes(api, deps);

    return { api, store, approvalRules, close: () => driver.close() };
  }

  test("PUT validates, GET projects and DELETE clears", async () => {
    const { api, close } = await harness();
    try {
      const refused = await api.request("/repos/acme/widgets/approval-rules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          floor: 1,
          rules: [
            {
              pattern: "tofu/backend/**",
              mode: "path",
              count: 1,
              approvers: [{ kind: "team", subject: "acme/ghosts" }],
            },
          ],
        }),
      });
      expect(refused.status).toBe(422);
      expect(await refused.text()).toContain("No team");

      const written = await api.request("/repos/acme/widgets/approval-rules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          floor: 2,
          rules: [
            {
              pattern: "tofu/frontend/**",
              mode: "path",
              count: 1,
              approvers: [{ kind: "team", subject: "acme/frontend" }],
            },
          ],
        }),
      });
      expect(written.status).toBe(200);
      const body = (await written.json()) as any;
      expect(body.floor).toBe(2);
      expect(body.required_approving_review_count).toBe(2);
      expect(body.require_code_owner_reviews).toBe(true);
      expect(body.rules).toHaveLength(1);

      const read = await api.request("/repos/acme/widgets/approval-rules");
      expect(read.status).toBe(200);
      expect(((await read.json()) as any).rules[0].capacity).toBe(body.rules[0].capacity);

      const removed = await api.request("/repos/acme/widgets/approval-rules", {
        method: "DELETE",
      });
      expect(removed.status).toBe(204);
      const empty = (await (await api.request("/repos/acme/widgets/approval-rules")).json()) as any;
      expect(empty.floor).toBe(0);
    } finally {
      close();
    }
  });

  test("the requirements endpoint names what the viewer can approve as", async () => {
    const { api, approvalRules, close } = await harness();
    try {
      const written = (await (
        await api.request("/repos/acme/widgets/approval-rules", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            floor: 1,
            rules: [
              {
                pattern: "tofu/frontend/**",
                mode: "path",
                count: 1,
                approvers: [{ kind: "team", subject: "acme/frontend" }],
              },
            ],
          }),
        })
      ).json()) as any;

      const requirement = await api.request("/repos/acme/widgets/pulls/1/requirements");
      expect(requirement.status).toBe(200);
      const before = (await requirement.json()) as any;
      expect(before.configured).toBe(true);
      expect(before.satisfied).toBe(false);
      expect(before.changed_paths).toContain("tofu/frontend/app.tsx");
      const frontend = before.requirements.find(
        (item: any) => item.capacity === written.rules[0].capacity,
      );
      expect(frontend).toMatchObject({ need: 1, have: 0, viewer_can_approve_as: true });

      // Alice approves as frontend; the floor counts the same person (0036).
      await approvalRules.putSatisfaction({
        scope: "acme/widgets",
        pullNumber: 1,
        ruleId: written.rules[0].id,
        approver: "alice",
        capacity: written.rules[0].capacity,
        headSha: HEAD,
        satisfiedAt: NOW,
      });

      const after = (await (
        await api.request("/repos/acme/widgets/pulls/1/requirements")
      ).json()) as any;
      expect(after.satisfied).toBe(true);
      expect(after.requirements.find((item: any) => item.key === "floor")).toMatchObject({
        have: 1,
      });
    } finally {
      close();
    }
  });
});
