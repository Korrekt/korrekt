import { describe, expect, test } from "bun:test";

import { HEAD, NOW, fixture, run } from "./fixtures";

/**
 * `mergeable`, `mergeStateStatus` and `reviewDecision`, which `gh pr view` and `gh pr
 * status` print.
 *
 * The three are answered from the one merge gate (`mergeability`, D41) plus `IsAncestor`,
 * so a test here is also a test that GraphQL and REST cannot disagree about why a pull may
 * merge, or about what its reviews decided.
 */
describe("pull request merge state", () => {
  const MERGE_STATE = `query {
    repository(owner: "acme", name: "widgets") {
      pullRequest(number: 7) { mergeable mergeStateStatus reviewDecision }
    }
  }`;

  async function mergeState(context: Awaited<ReturnType<typeof fixture>>) {
    return (await run(MERGE_STATE, context)).repository.pullRequest;
  }

  test("an up-to-date pull with its approvals is MERGEABLE and CLEAN", async () => {
    const context = await fixture();
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      reviewDecision: "APPROVED",
    });
  });

  test("a head that does not contain the base tip is BEHIND, and its mergeability is not guessed", async () => {
    // The eventual update happens in the contributor's git, so whether it conflicts is not a
    // question this forge can answer. `CONFLICTING`/`DIRTY` would be that guess: Enroute's
    // `DiffCommit` is a two-tree diff that "holds no opinion about how they are related", and
    // D21's merge replays the head's tree rather than running a three-way merge. A conflicted
    // pull therefore cannot be expressed in this fake — nothing in Korrekt computes conflicts
    // — and the pair below is what every behind pull answers.
    const context = await fixture({ ancestor: false });
    expect(await mergeState(context)).toEqual({
      mergeable: "UNKNOWN",
      mergeStateStatus: "BEHIND",
      reviewDecision: "APPROVED",
    });
  });

  test("short approvals are BLOCKED while the merge itself stays MERGEABLE", async () => {
    const context = await fixture();
    // An approval on an older commit is stale under `dismissStale`, so the rule needs one.
    const reviews = context.deps.store.repo("acme/widgets").reviews;
    const review = (await reviews.get("review-1"))!;
    await reviews.put(
      { ...review, version: review.version + 1, commitId: "f".repeat(40) },
      review.version,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "REVIEW_REQUIRED",
    });
  });

  test("a draft is DRAFT whatever else is true of it", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put({ ...pull, version: pull.version + 1, draft: true }, pull.version);
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "DRAFT",
      reviewDecision: "APPROVED",
    });
  });

  test("a failing required check is UNSTABLE, and a silent one blocks", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    const rule = (await bucket.protections.get("refs/heads/main"))!;
    await bucket.protections.put(
      { ...rule, version: rule.version + 1, requiredStatusChecks: ["build"] },
      rule.version,
    );

    // D38: a required check with no result is a failure, not a pass, so silence blocks.
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "APPROVED",
    });

    await bucket.checkRuns.put(
      {
        id: "run-1",
        version: 1,
        name: "build",
        headSha: HEAD,
        status: "completed",
        conclusion: "failure",
        startedAt: NOW,
      },
      0,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: "APPROVED",
    });
  });

  test("a request for changes is CHANGES_REQUESTED and blocks the merge", async () => {
    const context = await fixture();
    const reviews = context.deps.store.repo("acme/widgets").reviews;
    const review = (await reviews.get("review-1"))!;
    await reviews.put(
      { ...review, version: review.version + 1, state: "changes_requested" },
      review.version,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "CHANGES_REQUESTED",
    });
  });

  test("a dismissed review is DISMISSED and no longer holds the pull", async () => {
    const context = await fixture();
    const reviews = context.deps.store.repo("acme/widgets").reviews;
    const review = (await reviews.get("review-1"))!;
    await reviews.put(
      {
        ...review,
        version: review.version + 1,
        state: "changes_requested",
        dismissedAt: NOW,
        dismissedBy: { sub: "user-1", login: "octocat" },
        dismissalMessage: "fixed",
      },
      review.version,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "REVIEW_REQUIRED",
    });
  });

  test("a closed pull has no merge state", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put({ ...pull, version: pull.version + 1, state: "closed" }, pull.version);
    expect(await mergeState(context)).toEqual({
      mergeable: "UNKNOWN",
      mergeStateStatus: "UNKNOWN",
      reviewDecision: null,
    });
  });

  test("a list row answers from the record and pays for no substrate read", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put({ ...pull, version: pull.version + 1, draft: true }, pull.version);

    const data = await run(
      `query {
        repository(owner: "acme", name: "widgets") {
          pullRequests(first: 10) { nodes { number isDraft mergeable mergeStateStatus } }
        }
      }`,
      context,
    );
    // A draft is on the record; the rest would cost `ListRefs` + `IsAncestor` per row, so a
    // list leaves them `UNKNOWN` and the single-pull resolver fills them in.
    expect(data.repository.pullRequests.nodes[0]).toEqual({
      number: 7,
      isDraft: true,
      mergeable: "UNKNOWN",
      mergeStateStatus: "DRAFT",
    });
    expect(context.calls.isAncestor).toBe(0);
  });

  test("REST keeps its own vocabulary for the same pull", async () => {
    const context = await fixture({ ancestor: false });
    const response = await context.app.request("/api/v3/repos/acme/widgets/pulls/7", {
      headers: { authorization: `Bearer ${context.token}` },
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { mergeable: boolean; mergeable_state: string };
    // REST says "may it merge now", which a behind head cannot; GraphQL says "is there a
    // conflict", which the substrate cannot know. The reason lives in one gate, so the two
    // never disagree about why.
    expect(json.mergeable).toBe(false);
    expect(json.mergeable_state).toBe("blocked");
    expect(await mergeState(context)).toEqual({
      mergeable: "UNKNOWN",
      mergeStateStatus: "BEHIND",
      reviewDecision: "APPROVED",
    });
  });
});
