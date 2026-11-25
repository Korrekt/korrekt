import { describe, expect, test } from "bun:test";

import type { ReleaseRecord } from "../../src/store/types";
import { NOW, fixture, run } from "./fixtures";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("gh graphql coverage", () => {
  test("latestRelease is null without releases and the newest when there are", async () => {
    const context = await fixture();
    const query = `{ repository(owner: "acme", name: "widgets") {
      latestRelease { tagName name url }
    } }`;

    const empty = await run(query, context);
    expect(empty.repository.latestRelease).toBeNull();

    const bucket = context.deps.store.repo("acme/widgets");
    const author = { sub: "user-1", login: "octocat" };
    const release = (
      id: string,
      tagName: string,
      name: string,
      createdAt: number,
      draft = false,
    ): ReleaseRecord => ({
      id,
      version: 1,
      tagName,
      name,
      body: "",
      draft,
      prerelease: false,
      target: "main",
      author,
      createdAt,
      assets: [],
    });

    await bucket.releases.put(release("1", "v1.0.0", "First", NOW), 0);
    await bucket.releases.put(release("2", "v1.1.0", "Second", NOW + 60), 0);
    // A draft has not been published, so it is not the repository's latest release.
    await bucket.releases.put(release("3", "v9.0.0", "Draft", NOW + 120, true), 0);

    const data = await run(query, context);
    expect(data.repository.latestRelease).toEqual({
      tagName: "v1.1.0",
      name: "Second",
      url: "http://github.localhost/acme/widgets/releases/tag/v1.1.0",
    });

    // gh release list reads the connection, and marks the same release latest.
    const listed = await run(
      `{ repository(owner: "acme", name: "widgets") {
        releases(first: 2, orderBy: {field: CREATED_AT, direction: DESC}) {
          totalCount nodes { tagName isLatest isDraft }
        }
      } }`,
      context,
    );
    expect(listed.repository.releases.totalCount).toBe(3);
    expect(listed.repository.releases.nodes).toEqual([
      { tagName: "v9.0.0", isLatest: false, isDraft: true },
      { tagName: "v1.1.0", isLatest: true, isDraft: false },
    ]);

    // `gh release delete` asks for the release by tag and its database id, then issues the
    // REST delete with that id. Without the field the command failed before deleting.
    const byTag = await run(
      `{ repository(owner: "acme", name: "widgets") {
        release(tagName: "v1.1.0") { databaseId tagName isDraft }
      } }`,
      context,
    );
    expect(byTag.repository.release).toEqual({
      databaseId: expect.any(Number),
      tagName: "v1.1.0",
      isDraft: false,
    });
    expect(
      (
        await run(
          `{ repository(owner: "acme", name: "widgets") { release(tagName: "v0") { tagName } } }`,
          context,
        )
      ).repository.release,
    ).toBeNull();
  });

  // Three more shapes a live `gh` sweep sent, each of which failed the whole command before
  // its field or argument existed.
  test("the queries gh label list and gh org list send", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.labels.put(
      { id: "bug", version: 1, name: "bug", color: "ededed", description: "" },
      0,
    );
    await bucket.labels.put(
      { id: "chore", version: 1, name: "chore", color: "ededed", description: "" },
      0,
    );

    // An empty query means every label, which is what gh sends when no filter is typed.
    const all = await run(
      `{ repository(owner: "acme", name: "widgets") { labels(first: 30, query: "") { totalCount } } }`,
      context,
    );
    expect(all.repository.labels.totalCount).toBe(2);

    const filtered = await run(
      `{ repository(owner: "acme", name: "widgets") { labels(first: 30, query: "bu") { nodes { name } } } }`,
      context,
    );
    expect(filtered.repository.labels.nodes).toEqual([{ name: "bug" }]);

    const orgs = await run(
      `{ user(login: "octocat") {
        login organizations(first: 10) { nodes { login } totalCount }
      } }`,
      context,
    );
    expect(orgs.user.login).toBe("octocat");
    expect(orgs.user.organizations.nodes.map((node: { login: string }) => node.login)).toContain(
      "acme",
    );
  });

  test("gh issue status filters states inside filterBy", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.issues.put(
      {
        id: "open-1",
        version: 1,
        number: 1,
        title: "Open one",
        body: "mentions @octocat",
        state: "open",
        locked: false,
        author: { sub: "user-2", login: "hubot" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const mentioned = await run(
      `{ repository(owner: "acme", name: "widgets") {
        issues(filterBy: {mentioned: "octocat", states: OPEN}, first: 10) { totalCount }
      } }`,
      context,
    );
    expect(mentioned.repository.issues.totalCount).toBe(1);

    const closedOnly = await run(
      `{ repository(owner: "acme", name: "widgets") {
        issues(filterBy: {states: CLOSED}, first: 10) { totalCount }
      } }`,
      context,
    );
    expect(closedOnly.repository.issues.totalCount).toBe(0);
  });
});
