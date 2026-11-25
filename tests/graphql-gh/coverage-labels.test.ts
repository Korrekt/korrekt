import { describe, expect, test } from "bun:test";

import { fixture, run } from "./fixtures";
import { MIT_TEXT, serveTree } from "./tree";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("gh graphql coverage", () => {
  test("repository topics resolve from the projection", async () => {
    const context = await fixture();
    const meta = (await context.deps.store.repositories.get("acme/widgets"))!;
    await context.deps.store.repositories.put(
      { ...meta, version: meta.version + 1, topics: ["forge", "git"] },
      meta.version,
    );

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        repositoryTopics(first: 10) { nodes { topic { name } } totalCount }
      } }`,
      context,
    );
    expect(data.repository.repositoryTopics).toEqual({
      nodes: [{ topic: { name: "forge" } }, { topic: { name: "git" } }],
      totalCount: 2,
    });
  });

  // Captured from `GH_DEBUG=api gh pr edit 1 --add-label smoke --add-assignee octocat`:
  // gh resolves the label against Repository.labels, the login against
  // Repository.assignableUsers, sets both through updatePullRequest, and then adds labels
  // through the labelable mutation on a *pull* id. Every one of those steps failed on a
  // missing field or a pull the mutation did not know about.
  test("a pull is labelable and assignable through the mutations gh uses", async () => {
    const context = await fixture();
    const prId = btoa("PullRequestacme/widgets#7");
    const labelId = btoa("Labelacme/widgets#bug");
    const userId = btoa("Userhubot");

    const patched = await run(
      `mutation { updatePullRequest(input: {
        pullRequestId: "${prId}",
        assigneeIds: ["${userId}"],
        labelIds: ["${labelId}"]
      }) { pullRequest {
        labels(first: 10) { nodes { name } }
        assignees(first: 10) { nodes { login } }
      } } }`,
      context,
    );
    expect(patched.updatePullRequest.pullRequest).toEqual({
      labels: { nodes: [{ name: "bug" }] },
      assignees: { nodes: [{ login: "hubot" }] },
    });

    const extra = btoa("Labelacme/widgets#extra");
    const added = await run(
      `mutation { addLabelsToLabelable(input: {
        labelableId: "${prId}", labelIds: ["${extra}"]
      }) { labelable { ... on PullRequest { labels(first: 10) { nodes { name } } } } } }`,
      context,
    );
    expect(
      added.addLabelsToLabelable.labelable.labels.nodes.map((node: { name: string }) => node.name),
    ).toEqual(["bug", "extra"]);

    const resolved = await run(
      `{ repository(owner: "acme", name: "widgets") {
        labels(first: 10) { nodes { name } }
        assignableUsers(first: 10, query: "hubot") { nodes { login } }
        pullRequest(number: 7) { projectItems(first: 10) { totalCount pageInfo { hasNextPage } } }
      } }`,
      context,
    );
    expect(resolved.repository.assignableUsers).toEqual({ nodes: [{ login: "hubot" }] });
    expect(resolved.repository.pullRequest.projectItems).toEqual({
      totalCount: 0,
      pageInfo: { hasNextPage: false },
    });
    expect(resolved.repository.labels.nodes.map((node: { name: string }) => node.name)).toContain(
      "bug",
    );
  });

  // Captured from `GH_DEBUG=api gh repo view acme/widgets --json
  // latestRelease,languages,licenseInfo,primaryLanguage`: one query carries all four fields,
  // and three of them were absent here, so the whole command died on a schema error.
  test("repo view --json reports the languages in the default branch tree", async () => {
    const context = await fixture();
    serveTree(context, {
      "README.md": "# widgets",
      "src/index.ts": "export const a = 1;",
      "src/util.ts": "export const b = 2;",
    });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        primaryLanguage { name }
        languages(first: 100) { totalSize edges { size node { name } } }
      } }`,
      context,
    );

    const languages = data.repository.languages as {
      totalSize: number;
      edges: Array<{ size: number; node: { name: string } }>;
    };
    expect(languages.totalSize).toBe(3);

    // Percentages the way `gh repo view` renders them: the share of the language-bearing
    // files, which is what the sizes here count.
    const percentages = languages.edges.map((edge) => ({
      name: edge.node.name,
      percent: (edge.size / languages.totalSize) * 100,
    }));
    expect(percentages.map((entry) => entry.name).sort()).toEqual(["Markdown", "TypeScript"]);
    expect(percentages.reduce((sum, entry) => sum + entry.percent, 0)).toBeCloseTo(100, 6);
    expect(data.repository.primaryLanguage).toEqual({ name: "TypeScript" });
  });

  test("an MIT LICENSE file resolves licenseInfo", async () => {
    const context = await fixture();
    serveTree(context, { LICENSE: MIT_TEXT, "src/index.ts": "export const a = 1;" });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") { licenseInfo { key name nickname spdxId } } }`,
      context,
    );
    expect(data.repository.licenseInfo).toEqual({
      key: "mit",
      name: "MIT License",
      nickname: "MIT",
      spdxId: "MIT",
    });
  });

  test("a repository with no licence file reports licenseInfo null", async () => {
    const context = await fixture();
    serveTree(context, { "README.md": "# widgets", "src/index.ts": "export const a = 1;" });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") { licenseInfo { spdxId } } }`,
      context,
    );
    expect(data.repository.licenseInfo).toBeNull();
  });

  // A licence file whose text matches nothing this forge knows is not a licence it can name:
  // `gh repo view` shows whatever it is given as fact, so a guess is worse than `null`.
  test("a LICENSE whose text is unrecognised reports null, not a guess", async () => {
    const context = await fixture();
    serveTree(context, {
      "LICENSE.txt": "All rights reserved. Ask the author before you do anything.",
      "src/index.ts": "export const a = 1;",
    });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") { licenseInfo { spdxId } } }`,
      context,
    );
    expect(data.repository.licenseInfo).toBeNull();
  });

  test("a tree that cannot be read answers null rather than a guessed language", async () => {
    const context = await fixture();
    (context.deps.enroute as unknown as { listTree: () => Promise<never> }).listTree = async () => {
      throw new Error("object store unavailable");
    };

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        primaryLanguage { name }
        languages(first: 100) { totalSize edges { size } }
        licenseInfo { spdxId }
      } }`,
      context,
    );
    expect(data.repository.primaryLanguage).toBeNull();
    expect(data.repository.languages).toEqual({ totalSize: 0, edges: [] });
    expect(data.repository.licenseInfo).toBeNull();
  });
});
