import { describe, expect, test } from "bun:test";

import { verifyToken } from "../../src/enroute/hooks/token";
import { NOW, OTHER_REPO, OWN_REPO, SECRET, personToken, post, restHarness } from "./fixtures";

describe("a capability over REST is bound to its job (0046)", () => {
  test("leases through the worker's credential and receives the capability", async () => {
    const { api } = await restHarness();
    const leased = await api.request(
      post(`/repos/${OWN_REPO}/runner/lease`, personToken(), { runner: "runner-1" }),
    );
    expect(leased.status).toBe(200);
    const body = (await leased.json()) as {
      job: { id: string; ref: string };
      capability?: { token: string; job_id: string; ref: string; ref_protected: boolean };
    };
    expect(body.capability).toBeDefined();

    const verified = await verifyToken(body.capability?.token ?? "", SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims.capability?.job).toBe(body.job.id);
    expect(verified.claims.capability?.repo).toBe(OWN_REPO);
    expect(body.capability?.job_id).toBe(body.job.id);
    // `main` is the default branch, so its jobs are "protected ref" jobs even with no rule.
    expect(body.capability?.ref_protected).toBe(true);
  });

  test("acts for its own job and is refused every other", async () => {
    const { api, jobs, foreignJobs } = await restHarness();
    const leased = await api.request(
      post(`/repos/${OWN_REPO}/runner/lease`, personToken(), { runner: "runner-1" }),
    );
    expect(leased.status).toBe(200);
    const body = (await leased.json()) as { job: { id: string }; capability: { token: string } };
    const credential = body.capability.token;
    const other = jobs.find((job) => job.id !== body.job.id);
    expect(other).toBeDefined();
    if (!other) return;

    expect(
      (
        await api.request(
          post(`/repos/${OWN_REPO}/runner/jobs/${body.job.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(200);
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/jobs/${body.job.id}/logs`, credential)))
        .status,
    ).toBe(204);

    // Another job in the same repository: 404, so a job id is not an oracle.
    expect(
      (
        await api.request(
          post(`/repos/${OWN_REPO}/runner/jobs/${other.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api.request(
          post(`/repos/${OWN_REPO}/runner/jobs/${other.id}/complete`, credential, {
            conclusion: "failure",
          }),
        )
      ).status,
    ).toBe(404);

    // Another repository's job — by its real id — is the same 404 a repository the
    // credential does not know gets. Both the foreign id and its own id are refused on
    // that repository, so the answer is about the repository, not an unknown job.
    const foreign = foreignJobs[0];
    expect(foreign).toBeDefined();
    if (!foreign) return;
    expect(
      (
        await api.request(
          post(`/repos/${OTHER_REPO}/runner/jobs/${foreign.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api.request(
          post(`/repos/${OTHER_REPO}/runner/jobs/${body.job.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(404);

    // Leasing is the worker's own operation, and minting is a person's.
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/lease`, credential, {}))).status,
    ).toBe(403);
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/token`, credential, {}))).status,
    ).toBe(403);

    // The job it names is the one it can report; the result is recorded.
    const done = await api.request(
      post(`/repos/${OWN_REPO}/runner/jobs/${body.job.id}/complete`, credential, {
        conclusion: "success",
        exit_code: 0,
      }),
    );
    expect(done.status).toBe(200);
  });
});
