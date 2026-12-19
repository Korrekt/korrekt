import { describe, expect, test } from "bun:test";

import { fixture, run } from "./fixtures";

type Context = Awaited<ReturnType<typeof fixture>>;

// A reader may read a repository, not edit it (0005). The labelable and assignable
// mutations resolve an issue or a pull from its node id and then write the record; the
// REST routes for the same edit ask for write access, so a GraphQL caller must not hold a
// permission the REST caller does not (0005).
describe("gh graphql mutations respect write access", () => {
  const NO_WRITE = "You do not have write access to this repository.";

  const readerOf = (context: Context) => ({
    ...context.claims,
    sub: "user-9",
    login: "reader",
    groups: ["korrekt:acme:read"],
  });

  async function seedOneIssue(context: Context) {
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.labels.put(
      { id: "extra", version: 1, name: "extra", color: "eeeeee", description: "" },
      0,
    );
    await bucket.issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Open one",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-2", login: "hubot" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: context.deps.now(),
        updatedAt: context.deps.now(),
      },
      0,
    );
  }

  test("a reader cannot label an issue or a pull through the mutations", async () => {
    const context = await fixture();
    const reader = readerOf(context);
    await seedOneIssue(context);

    const labelId = btoa("Labelacme/widgets#extra");
    for (const labelableId of [btoa("Issueacme/widgets#1"), btoa("PullRequestacme/widgets#7")]) {
      await expect(
        run(
          `mutation { addLabelsToLabelable(input: { labelableId: "${labelableId}", labelIds: ["${labelId}"] }) { labelable { ... on Issue { id } ... on PullRequest { id } } } }`,
          context,
          reader,
        ),
      ).rejects.toThrow(NO_WRITE);
    }

    const bucket = context.deps.store.repo("acme/widgets");
    expect((await bucket.issues.get("1"))?.labels).toEqual([]);
    expect((await bucket.pulls.list())[0]?.labels ?? []).toEqual([]);
  });

  test("a reader cannot assign an issue or a pull through the mutations", async () => {
    const context = await fixture();
    const reader = readerOf(context);
    await seedOneIssue(context);

    const userId = btoa("Userhubot");
    for (const assignableId of [
      btoa("Issueacme/widgets#1"),
      btoa("PullRequestacme/widgets#7"),
    ]) {
      await expect(
        run(
          `mutation { addAssigneesToAssignable(input: { assignableId: "${assignableId}", assigneeIds: ["${userId}"] }) { assignable { ... on Issue { id } ... on PullRequest { id } } } }`,
          context,
          reader,
        ),
      ).rejects.toThrow(NO_WRITE);
    }

    const bucket = context.deps.store.repo("acme/widgets");
    expect((await bucket.issues.get("1"))?.assignees).toEqual([]);
    expect((await bucket.pulls.list())[0]?.assignees ?? []).toEqual([]);
  });
});
