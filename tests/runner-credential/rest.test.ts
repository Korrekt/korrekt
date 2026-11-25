import { describe, expect, test } from "bun:test";

import { decideAuthorize } from "../../src/enroute/hooks/authorize";
import { verifyToken } from "../../src/enroute/hooks/token";
import {
  FORBIDDEN,
  NOW,
  OTHER_REPO,
  OWN_REPO,
  SECRET,
  answer,
  app,
  bearer,
  call,
  personToken,
  post,
  runnerToken,
} from "./fixtures";

describe("a runner credential over REST (D43)", () => {
  test("leases a job from its own repository", async () => {
    const { api } = await app();

    const leased = await api.request(post(`/repos/${OWN_REPO}/runner/lease`, runnerToken(), {}));

    expect(leased.status).toBe(200);
    const body = (await leased.json()) as { job: { name: string } };
    expect(body.job.name).toBe("build");
  });

  test("is refused, as not found, on a repository it is not scoped to", async () => {
    const { api } = await app();

    const leased = await api.request(post(`/repos/${OTHER_REPO}/runner/lease`, runnerToken(), {}));

    // 404 rather than 403: a worker must not be able to tell which other repositories
    // exist, and this route has no other answer to give.
    expect(leased.status).toBe(404);
  });

  test("cannot reach a person's route on its own repository", async () => {
    const { api } = await app();

    const response = await api.request(
      new Request(`http://github.localhost/repos/${OWN_REPO}/issues`, {
        headers: { authorization: `Bearer ${runnerToken()}` },
      }),
    );

    // Authenticated, and not allowed: 403 says so where 404 would pretend the repository
    // the helper names does not exist.
    expect(response.status).toBe(403);
    const body = (await response.json()) as { message: string; permission?: string };
    expect(body.message).toContain("runner");
    expect(body.permission).toBe("runner");
  });

  test("an ordinary write token is unaffected on both repositories", async () => {
    const { api } = await app();

    for (const key of [OWN_REPO, OTHER_REPO]) {
      const leased = await api.request(post(`/repos/${key}/runner/lease`, personToken(), {}));
      expect(leased.status).toBe(200);
    }
  });

  test("a repository admin can mint one, and the minted token is scoped", async () => {
    const { api } = await app();

    const minted = await api.request(
      post(`/repos/${OWN_REPO}/runner/token`, personToken(), { runner: "ip-10-0-0-7" }),
    );
    expect(minted.status).toBe(201);
    const body = (await minted.json()) as { token: string; repo: string; expires_at: string };
    expect(body.repo).toBe(OWN_REPO);

    const verified = await verifyToken(body.token, SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims.runner).toEqual({ repo: OWN_REPO });
    expect(verified.claims.groups).toEqual([]);
    expect(verified.claims.jti).toBeDefined();

    // The credential it handed out does the worker's job and nothing else.
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/lease`, body.token, {}))).status,
    ).toBe(200);
    expect(
      (await api.request(post(`/repos/${OTHER_REPO}/runner/lease`, body.token, {}))).status,
    ).toBe(404);
    expect(
      answer(
        await decideAuthorize(
          call({ access: "ACCESS_WRITE", headers: bearer(body.token) }),
          { tokenSecret: SECRET, repoExists: () => true },
          NOW,
        ),
      ),
    ).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("a runner credential cannot mint another one", async () => {
    const { api } = await app();

    const response = await api.request(post(`/repos/${OWN_REPO}/runner/token`, runnerToken(), {}));

    expect(response.status).toBe(403);
  });

  test("only the runner protocol is open to a runner credential", async () => {
    // Imported here so the rest of this file exercises behaviour rather than module loading.
    const { runnerProtocolPath } = await import("../../src/auth/runner");

    for (const [method, path, allowed] of [
      ["POST", "/repos/acme/widgets/runner/lease", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/heartbeat", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/logs", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/complete", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/artifacts", true],
      ["GET", "/api/v3/repos/acme/widgets/runner/status", true],
      ["POST", "/api/v3/repos/acme/gadgets/runner/lease", false],
      ["POST", "/api/v3/repos/acme/widgets/runner/token", false],
      ["GET", "/api/v3/repos/acme/widgets/issues", false],
      ["GET", "/api/v3/user/repos", false],
      ["GET", "/api/v3/repos/acme/widgets/runner/lease", false],
      ["POST", "/api/v3/search/repositories", false],
    ] as const) {
      expect({ method, path, allowed: runnerProtocolPath(method, path, OWN_REPO) }).toEqual({
        method,
        path,
        allowed,
      });
    }
  });
});
