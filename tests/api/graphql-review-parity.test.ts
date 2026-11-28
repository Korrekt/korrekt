import { describe, expect, test } from "bun:test";

import type { ApprovalRuleStore } from "../../src/policy/approval-rules";
import type { NotificationRecord } from "../../src/store/types";
import { memoryApprovalStore } from "../web-approvals/fixtures";
import { COMMIT, fixture, installCleanup } from "./fixtures";
import {
  announcements,
  asWriter,
  b64,
  gql,
  pullNodeId,
  recordingWebhooks,
  seedPull,
  send,
  type Captured,
  type Request,
  type Store,
} from "./parity-support";

installCleanup();

/** A deployment-shaped approval store with the floor at one, so an approval has somewhere to land. */
async function fixtureWithFloor(): Promise<{
  request: Request;
  store: Store;
  approvalRules: ApprovalRuleStore;
  events: Captured[];
}> {
  const approvalRules = memoryApprovalStore();
  await approvalRules.replaceRules("acme/widgets", { floor: 1, rules: [] });
  const { events, dispatcher } = recordingWebhooks();
  const built = await fixture({ webhooks: dispatcher, approvalRules });
  await seedPull(built.store);
  return { ...built, approvalRules, events };
}

async function reviewFacts(
  context: Awaited<ReturnType<typeof fixtureWithFloor>>,
  submit: (request: Request) => Promise<void>,
): Promise<Record<string, any>> {
  await submit(context.request);
  const reviews = (await context.store.repo("acme/widgets").reviews.list()).map((review) => ({
    state: review.state,
    login: review.author.login,
    capacity: review.capacity,
  }));
  const satisfactions = await context.approvalRules.listSatisfactions("acme/widgets", 1);
  const facts = await announcements(context.store);
  const pull = await context.store.repo("acme/widgets").pulls.get("1");
  return { reviews, satisfactions, ...facts, events: context.events, pull };
}

describe("a review records the same evidence from both tiers (0030, 0115)", () => {
  test("a GraphQL approval satisfies the same requirement as REST", async () => {
    const rest = await fixtureWithFloor();
    const restFacts = await reviewFacts(rest, async (request) => {
      await send(request, "/api/v3/repos/acme/widgets/pulls/1/reviews", {
        event: "APPROVE",
        body: "Fine",
      });
    });

    const graph = await fixtureWithFloor();
    const graphFacts = await reviewFacts(graph, async (request) => {
      const answer = await gql(
        request,
        "mutation($input: AddPullRequestReviewInput!){addPullRequestReview(input:$input){pullRequestReview{state}}}",
        { input: { pullRequestId: pullNodeId, event: "APPROVE", body: "Fine" } },
      );
      expect(answer.errors).toBeUndefined();
    });

    expect(graphFacts.reviews).toEqual(restFacts.reviews);
    expect(graphFacts.satisfactions).toEqual(restFacts.satisfactions);
    expect(graphFacts.audits).toEqual(restFacts.audits);
    expect(graphFacts.notifications).toEqual(restFacts.notifications);
    expect(graphFacts.events).toEqual(restFacts.events);

    // The evidence is the point: one approval, answering the floor, from the same person,
    // and the reviewer is no longer on the waiting list.
    expect(graphFacts.satisfactions).toEqual([
      expect.objectContaining({ approver: "octocat", capacity: "floor", headSha: COMMIT }),
    ]);
    expect(restFacts.satisfactions.length).toBe(1);
    expect(graphFacts.pull?.requestedReviewers).toEqual([]);
  });
});

describe("a review comment announces the same way from both tiers (0100, 0115)", () => {
  test("a reply joins its thread and notifies the person who wrote the root", async () => {
    const graph = await fixture();
    await seedPull(graph.store, { requestedReviewers: [] });

    await send(graph.request, "/api/v3/repos/acme/widgets/pulls/1/comments", {
      body: "A thread",
      path: "src/a.ts",
      line: 4,
    });
    const root = (await graph.store.repo("acme/widgets").reviewComments.list()).find(
      (comment) => comment.body === "A thread",
    );

    const hubot = asWriter(graph.app, "hubot");
    const made = await gql(
      hubot,
      "mutation($input: AddPullRequestReviewCommentInput!){addPullRequestReviewComment(input:$input){comment{id}}}",
      {
        input: {
          pullRequestId: pullNodeId,
          body: "A reply",
          path: "src/a.ts",
          line: 4,
          inReplyTo: b64(`PullRequestReviewComment${root?.id ?? ""}`),
        },
      },
    );
    expect(made.errors).toBeUndefined();

    const comments = await graph.store.repo("acme/widgets").reviewComments.list();
    const reply = comments.find((comment) => comment.body === "A reply");
    expect(reply?.inReplyTo).toBe(root?.id);

    const notifications = (await graph.store.notifications.list()) as NotificationRecord[];
    // The root's author (octocat) hears about the reply; the reply's own author does not.
    expect(notifications.map((row) => `${row.reason}:${row.login}`)).toContain("comment:octocat");
  });
});
