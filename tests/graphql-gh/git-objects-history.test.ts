import { describe, expect, test } from "bun:test";

import { BASE, HEAD, MID, NOW, TREE, commitOf, fixture, run } from "./fixtures";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("git objects and permissions", () => {
  const REPO = `repository(owner: "acme", name: "widgets")`;

  /** A fake that answers `ListCommits` from a fixed table, one entry per object id. */
  function serveCommits(
    context: Awaited<ReturnType<typeof fixture>>,
    commits: Array<ReturnType<typeof commitOf>>,
  ): void {
    const byId = new Map(commits.map((commit) => [commit.id, commit]));
    const enroute = context.deps.enroute as unknown as {
      listCommits: (key: string, commitId: string) => Promise<unknown>;
    };
    enroute.listCommits = async (_key: string, commitId: string) => ({
      commits: byId.has(commitId) ? [byId.get(commitId)] : [],
      nextPageToken: "",
    });
  }

  test("commits walks the real history and stops at the merge base", async () => {
    const context = await fixture();
    const enroute = context.deps.enroute as unknown as {
      findMergeBases: () => Promise<unknown>;
      listCommits: (key: string, sha: string, options: { pageToken: string }) => Promise<unknown>;
    };
    enroute.findMergeBases = async () => ({ baseCommitIds: [BASE], exhausted: false });
    // Two pages, the second of which reaches the merge base: the walk must stop there and
    // must not count the base commit as one of the pull's own.
    enroute.listCommits = async (_key, sha, options) => {
      if (sha !== HEAD) return { commits: [commitOf(sha, "elsewhere")], nextPageToken: "" };
      return options.pageToken === "p2"
        ? { commits: [commitOf(BASE, "base")], nextPageToken: "" }
        : {
            commits: [
              commitOf(HEAD, "head", { body: "why", parents: [MID] }),
              commitOf(MID, "mid"),
            ],
            nextPageToken: "p2",
          };
    };

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) {
        commits(first: 10) { totalCount nodes { commit {
          oid abbreviatedOid commitUrl message messageHeadline messageBody
          authoredDate committedDate
          author { name email user { login } }
          committer { name }
          tree { oid }
          repository { nameWithOwner }
          authors(first: 2) { totalCount nodes { name email } }
          parents(first: 1) { totalCount nodes { oid } }
        } } }
      } } }`,
      context,
    );
    const connection = data.repository.pullRequest.commits;
    expect(connection.totalCount).toBe(2);
    // Chronological, as GitHub orders `PullRequest.commits`: `gh` asks for `last: 1` to
    // mean the head, and a head-first list made that query answer the oldest commit.
    expect(connection.nodes.map((node: any) => node.commit.oid)).toEqual([MID, HEAD]);
    expect(connection.nodes[1].commit).toEqual({
      oid: HEAD,
      abbreviatedOid: HEAD.slice(0, 7),
      commitUrl: `http://github.localhost/acme/widgets/commit/${HEAD}`,
      message: "head\n\nwhy",
      messageHeadline: "head",
      messageBody: "why",
      authoredDate: new Date(NOW * 1000).toISOString(),
      committedDate: new Date(NOW * 1000).toISOString(),
      author: { name: "Octocat", email: "octocat@example.com", user: { login: "octocat" } },
      committer: { name: "Octocat" },
      tree: { oid: TREE },
      repository: { nameWithOwner: "acme/widgets" },
      authors: {
        totalCount: 1,
        nodes: [{ name: "Octocat", email: "octocat@example.com" }],
      },
      parents: { totalCount: 1, nodes: [{ oid: MID }] },
    });

    // `first` and `last` page the walk; `totalCount` stays the whole of it.
    const first = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits(first: 1) { totalCount nodes { commit { oid } } } } } }`,
      context,
    );
    expect(first.repository.pullRequest.commits.totalCount).toBe(2);
    expect(first.repository.pullRequest.commits.nodes.map((n: any) => n.commit.oid)).toEqual([MID]);

    const last = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits(last: 1) { totalCount nodes { commit { oid } } } } } }`,
      context,
    );
    expect(last.repository.pullRequest.commits.totalCount).toBe(2);
    expect(last.repository.pullRequest.commits.nodes.map((n: any) => n.commit.oid)).toEqual([HEAD]);
  });

  test("a measured count answers totalCount, and the nodes walk only as far as asked", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const stored = await pulls.get("7");
    if (!stored) throw new Error("fixture pull missing");
    await pulls.put(
      {
        ...stored,
        version: stored.version + 1,
        stats: {
          headSha: HEAD,
          baseSha: BASE,
          additions: 0,
          deletions: 0,
          changedFiles: 0,
          commits: 2,
        },
      },
      stored.version,
    );

    let pages = 0;
    (context.deps.enroute as unknown as { listCommits: unknown }).listCommits = async () => {
      pages++;
      return { commits: [commitOf(HEAD, "head"), commitOf(MID, "mid")], nextPageToken: "" };
    };

    // Asked for nothing but the count, the resolver reads no commit: the record has it.
    const counted = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits { totalCount } } } }`,
      context,
    );
    expect(counted.repository.pullRequest.commits.totalCount).toBe(2);
    expect(pages).toBe(0);

    // `last: 1` is the newest commit, and the walk stops after it rather than reading the
    // whole history: the count is already known.
    const last = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits(last: 1) { totalCount nodes { commit { oid } } } } } }`,
      context,
    );
    expect(last.repository.pullRequest.commits).toEqual({
      totalCount: 2,
      nodes: [{ commit: { oid: HEAD } }],
    });
    expect(pages).toBe(1);
  });

  test("a head in another repository answers no commits and no files, not a fake one", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put(
      { ...pull, version: pull.version + 1, headRepo: "other/widgets" },
      pull.version,
    );

    // Neither walk may start: the objects belong to a repository this one cannot read.
    let listed = 0;
    const enroute = context.deps.enroute as unknown as {
      listCommits: () => Promise<unknown>;
      diffCommit: () => Promise<unknown>;
    };
    enroute.listCommits = async () => {
      listed++;
      return { commits: [commitOf(HEAD, "not ours")], nextPageToken: "" };
    };
    enroute.diffCommit = async () => {
      listed++;
      return { changes: [{ path: "theirs.ts", newObjectId: "8".repeat(40) }], truncated: false };
    };

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) {
        commits(first: 10) { totalCount nodes { commit { oid } } }
        files(first: 10) { totalCount nodes { path additions } }
      } } }`,
      context,
    );
    expect(data.repository.pullRequest.commits).toEqual({ totalCount: 0, nodes: [] });
    expect(data.repository.pullRequest.files).toEqual({ totalCount: 0, nodes: [] });
    expect(listed).toBe(0);
  });

  test("a merge commit and a review's commit carry their real message", async () => {
    const context = await fixture();
    serveCommits(context, [commitOf(MID, "Merge pull request #7", { body: "squashed" })]);
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put(
      {
        ...pull,
        version: pull.version + 1,
        state: "merged",
        mergedAt: NOW,
        mergeCommit: MID,
      },
      pull.version,
    );

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) {
        mergeCommit { oid message messageHeadline messageBody }
        reviews(first: 5) { nodes { state commit { oid message } } }
      } } }`,
      context,
    );
    expect(data.repository.pullRequest.mergeCommit).toEqual({
      oid: MID,
      message: "Merge pull request #7\n\nsquashed",
      messageHeadline: "Merge pull request #7",
      messageBody: "squashed",
    });
    // The review was written against HEAD, which the fake does not serve: the commit field
    // answers null rather than a Commit with no message.
    expect(data.repository.pullRequest.reviews.nodes[0].commit).toBeNull();
  });
});
