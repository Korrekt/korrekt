import { describe, expect, test } from "bun:test";

import { graphql } from "graphql";
import { Hono } from "hono";
import { nodeId, type ApiDeps, type ApiEnv } from "../../src/api/v3/helpers";
import { createGraphQLSchema } from "../../src/api/graphql/schema";
import { registerProposalRoutes } from "../../src/api/v3/proposals";
import { registerPullRoutes } from "../../src/api/v3/pulls";
import { verifyToken } from "../../src/enroute/hooks/token";
import { accessFromClaims } from "../../src/policy/access";
import { PROPOSAL_QUOTA } from "../../src/policy/proposals";
import { FIRST, NOW, SECRET, bodyOf, fixture } from "./fixtures";
import { postReceive, pull } from "./support";

describe("proposals over REST", () => {
  async function service() {
    const base = await fixture();
    const deps: ApiDeps = {
      enroute: base.enroute.client,
      store: base.store,
      registry: {
        ready: () => true,
        has: (key) => key === "acme/widgets",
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
      tokenSecret: SECRET,
      now: () => NOW,
    };

    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      const header = c.req.header("authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
      const verified = await verifyToken(token, SECRET, NOW);
      if (!verified.ok) return c.json({ message: "Requires authentication" }, 401);
      c.set("claims", verified.claims);
      c.set("access", await accessFromClaims(base.store, verified.claims));
      await next();
    });
    registerPullRoutes(api, deps);
    registerProposalRoutes(api, deps);

    const request = (login: string, groups: string[], path: string, init: RequestInit = {}) =>
      api.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${base.token(login, groups)}`,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    return { ...base, deps, request };
  }

  test("closing a proposal deletes its branch", async () => {
    const { store, enroute, authorizeWrite, hooks, request } = await service();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    const response = await request(
      "octocat",
      ["korrekt:acme:write"],
      "/repos/acme/widgets/pulls/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: "closed" }),
      },
    );

    expect(response.status).toBe(200);
    expect((await bodyOf(response)).state).toBe("closed");
    expect(enroute.updates).toContainEqual({
      refname: "refs/heads/pr/dana/fix",
      oldObjectId: FIRST,
    });
    expect(await store.repo("acme/widgets").pulls.list()).toHaveLength(1);
  });

  test("`gh pr close` deletes the branch through GraphQL", async () => {
    const { store, enroute, deps } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const result = await graphql({
      schema: createGraphQLSchema(),
      source: `mutation ($id: ID!) {
        closePullRequest(input: { pullRequestId: $id }) {
          pullRequest { number state }
        }
      }`,
      variableValues: { id: nodeId("PullRequest", "acme/widgets#1") },
      contextValue: {
        deps,
        claims: {
          sub: "user-octocat",
          login: "octocat",
          groups: ["korrekt:acme:write"],
          exp: NOW + 3600,
        },
      },
    });

    expect(result.errors).toBeUndefined();
    expect(await store.repo("acme/widgets").pulls.get("1")).toMatchObject({ state: "closed" });
    expect(enroute.updates).toContainEqual({
      refname: "refs/heads/pr/dana/fix",
      oldObjectId: FIRST,
    });
  });

  test("a closed proposal cannot be reopened", async () => {
    const { store, request } = await service();
    await store
      .repo("acme/widgets")
      .pulls.put({ ...pull(1, "pr/dana/fix", "closed"), closedAt: NOW }, 0);

    const response = await request(
      "octocat",
      ["korrekt:acme:write"],
      "/repos/acme/widgets/pulls/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: "open" }),
      },
    );

    expect(response.status).toBe(422);
  });

  test("the switch is readable, writable and audited", async () => {
    const { store, authorizeWrite, request } = await service();

    const before = await request(
      "dana",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/settings",
    );
    expect(before.status).toBe(200);
    expect((await bodyOf(before)).accept_outside_contributions).toBe(true);

    const refused = await request(
      "dana",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/settings",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept_outside_contributions: false }),
      },
    );
    expect(refused.status).toBe(403);

    const updated = await request(
      "octocat",
      ["korrekt:acme:write"],
      "/repos/acme/widgets/proposals/settings",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept_outside_contributions: false }),
      },
    );
    expect(updated.status).toBe(200);
    expect(await bodyOf(updated)).toEqual({ accept_outside_contributions: false });
    expect((await store.repositories.get("acme/widgets"))?.acceptOutsideContributions).toBe(false);

    const audit = await store.audit.list();
    expect(audit.some((entry) => entry.action === "repo.update")).toBe(true);

    // The switch reaches the push path, not just the route.
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    expect(grant.kind).toBe("denied");
  });

  test("the list carries the owner and the caller's quota", async () => {
    const { store, request } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const response = await request("dana", ["korrekt:acme:read"], "/repos/acme/widgets/proposals");
    expect(response.status).toBe(200);

    const body = await bodyOf(response);
    expect(body.accept_outside_contributions).toBe(true);
    expect(body.quota).toEqual({ limit: PROPOSAL_QUOTA, used: 1, remaining: PROPOSAL_QUOTA - 1 });
    expect(body.proposals).toHaveLength(1);
    expect(body.proposals[0]).toMatchObject({
      number: 1,
      owner: "dana",
      branch: "pr/dana/fix",
      draft: true,
      state: "open",
    });
  });

  test("the author promotes a draft without write access", async () => {
    const { store, request } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const promoted = await request(
      "dana",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draft: false }),
      },
    );
    expect(promoted.status).toBe(200);
    expect((await bodyOf(promoted)).draft).toBe(false);
    expect((await store.repo("acme/widgets").pulls.list())[0]?.draft).toBe(false);
  });

  test("somebody else cannot promote another account's draft", async () => {
    const { store, request } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const refused = await request(
      "erin",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draft: false }),
      },
    );
    expect(refused.status).toBe(403);
  });
});
