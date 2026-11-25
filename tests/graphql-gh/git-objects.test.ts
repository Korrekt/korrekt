import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";
import { BASE, NOW, TREE, commitOf, fixture, run } from "./fixtures";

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

  test("an administrator reads ADMIN, a writer WRITE and a reader READ", async () => {
    const context = await fixture();
    const query = `{ ${REPO} { viewerPermission viewerCanAdminister } }`;

    // D36's evaluator, the one REST's `permissions` object reads: the two surfaces may not
    // answer this differently, and reporting write as ADMIN is what the defect was.
    const admin = await run(query, context, { ...context.claims, groups: ["korrekt:acme:admin"] });
    expect(admin.repository).toEqual({ viewerPermission: "ADMIN", viewerCanAdminister: true });

    const writer = await run(query, context);
    expect(writer.repository).toEqual({ viewerPermission: "WRITE", viewerCanAdminister: false });

    const reader = await run(query, context, { ...context.claims, groups: ["korrekt:acme:read"] });
    expect(reader.repository).toEqual({ viewerPermission: "READ", viewerCanAdminister: false });
  });

  test("the merge flags describe what this forge does", async () => {
    const context = await fixture();
    // `gh repo view --json` asks all four. Squash is the only merge this substrate can
    // produce (0020), and a merge never deletes the head branch, so those are the answers.
    const answer = await run(
      `{ ${REPO} { squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed deleteBranchOnMerge } }`,
      context,
    );
    expect(answer.repository).toEqual({
      squashMergeAllowed: true,
      mergeCommitAllowed: false,
      rebaseMergeAllowed: false,
      deleteBranchOnMerge: false,
    });
  });

  test("REST and GraphQL agree about who may administer", async () => {
    const context = await fixture();
    const adminClaims = { ...context.claims, groups: ["korrekt:acme:admin"] };
    const adminToken = mintToken(
      {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:acme:admin"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-admin",
      },
      "secret",
    );
    const response = await context.app.request("/api/v3/repos/acme/widgets", {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { permissions: { admin: boolean; push: boolean } };
    const graph = await run(
      `{ ${REPO} { viewerPermission viewerCanAdminister } }`,
      context,
      adminClaims,
    );
    expect(json.permissions.admin).toBe(graph.repository.viewerCanAdminister);
    // `push` is write, and write is implied by ADMIN: the ladder is one evaluator, not two.
    expect(json.permissions.push).toBe(graph.repository.viewerPermission !== "READ");
    expect(graph.repository.viewerPermission).toBe("ADMIN");
  });

  test("defaultBranchRef resolves the branch tip, and null for an unborn branch", async () => {
    const context = await fixture();
    serveCommits(context, [commitOf(BASE, "Seed the repository", { body: "why it exists" })]);

    const data = await run(
      `{ ${REPO} { defaultBranchRef { name target { ... on Commit {
        oid messageHeadline messageBody committedDate
      } } } } }`,
      context,
    );
    expect(data.repository.defaultBranchRef).toEqual({
      name: "main",
      target: {
        oid: BASE,
        messageHeadline: "Seed the repository",
        messageBody: "why it exists",
        committedDate: new Date(NOW * 1000).toISOString(),
      },
    });

    const unborn = await fixture();
    const enroute = unborn.deps.enroute as unknown as { listRefs: () => Promise<unknown> };
    enroute.listRefs = async () => ({ refs: [], defaultBranch: "refs/heads/main" });
    const empty = await run(`{ ${REPO} { defaultBranchRef { name target { oid } } } }`, unborn);
    // The branch is named, but there is no commit to name: a Commit whose message was never
    // read is exactly what the non-nullable field cannot hold.
    expect(empty.repository.defaultBranchRef).toEqual({ name: "main", target: null });
  });

  test("object resolves branches, HEAD, full ids and ^{tree}, and null for the rest", async () => {
    const context = await fixture();
    serveCommits(context, [commitOf(BASE, "Seed the repository")]);
    const enroute = context.deps.enroute as unknown as {
      listTree: () => Promise<unknown>;
    };
    enroute.listTree = async () => ({
      entries: [
        { path: "src", kind: "tree" as const, objectId: "a".repeat(40) },
        { path: "README.md", kind: "blob" as const, objectId: "b".repeat(40) },
        { path: "src/hook.ts", kind: "blob" as const, objectId: "c".repeat(40) },
      ],
      truncated: false,
    });

    const data = await run(
      `query {
        ${REPO} {
          branch: object(expression: "main") { ... on Commit { oid message } }
          qualified: object(expression: "refs/heads/main") { ... on Commit { oid } }
          head: object(expression: "HEAD") { ... on Commit { oid } }
          full: object(expression: "${BASE}") { ... on Commit { oid } }
          tree: object(expression: "main^{tree}") { ... on Tree { oid entries { name type oid } } }
          missing: object(expression: "no-such-branch") { oid }
          shortId: object(expression: "1111111") { oid }
        }
      }`,
      context,
    );
    expect(data.repository.branch).toEqual({ oid: BASE, message: "Seed the repository" });
    expect(data.repository.qualified.oid).toBe(BASE);
    expect(data.repository.head.oid).toBe(BASE);
    expect(data.repository.full.oid).toBe(BASE);
    // `ListTree` names every path under the tree from its root, so `entries` is one level.
    expect(data.repository.tree).toEqual({
      oid: TREE,
      entries: [
        { name: "src", type: "tree", oid: "a".repeat(40) },
        { name: "README.md", type: "blob", oid: "b".repeat(40) },
      ],
    });
    expect(data.repository.missing).toBeNull();
    // Enroute has no `rev-parse`, so an abbreviated id cannot be resolved without scanning
    // every ref; null says "not known here" instead of a guess.
    expect(data.repository.shortId).toBeNull();
  });

  test("changed files carry the change kind and the numbers REST reports", async () => {
    const context = await fixture();
    const added = "d".repeat(40);
    const removed = "e".repeat(40);
    const before = "f".repeat(40);
    const after = "9".repeat(40);
    const enroute = context.deps.enroute as unknown as {
      findMergeBases: () => Promise<unknown>;
      diffCommit: () => Promise<unknown>;
      getObject: (key: string, objectId: string) => Promise<unknown>;
    };
    enroute.findMergeBases = async () => ({ baseCommitIds: [BASE], exhausted: false });
    enroute.diffCommit = async () => ({
      changes: [
        { path: "src/hook-retry.ts", newObjectId: added },
        { path: "probe.txt", oldObjectId: removed },
        { path: "README.md", oldObjectId: before, newObjectId: after },
      ],
      truncated: false,
    });
    const texts: Record<string, string> = {
      [added]: "export const retry = 1;\nexport const once = 2;\n",
      [removed]: "one\ntwo\n",
      [before]: "title\n",
      [after]: "title\n\nbody\n",
    };
    enroute.getObject = async (_key: string, objectId: string) => {
      const data = new TextEncoder().encode(texts[objectId] ?? "");
      return { header: { kind: "blob" as const, size: data.length }, data };
    };

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) { files(first: 5) {
        totalCount nodes { path changeType additions deletions changes }
      } } } }`,
      context,
    );
    expect(data.repository.pullRequest.files).toEqual({
      totalCount: 3,
      nodes: [
        {
          path: "src/hook-retry.ts",
          changeType: "ADDED",
          additions: 2,
          deletions: 0,
          changes: 2,
        },
        { path: "probe.txt", changeType: "DELETED", additions: 0, deletions: 2, changes: 2 },
        { path: "README.md", changeType: "MODIFIED", additions: 2, deletions: 0, changes: 2 },
      ],
    });

    // The REST route counts with the same renderer, so the two must not drift (0008).
    const response = await context.app.request("/api/v3/repos/acme/widgets/pulls/7/files", {
      headers: { authorization: `Bearer ${context.token}` },
    });
    expect(response.status).toBe(200);
    const files = (await response.json()) as Array<{
      filename: string;
      additions: number;
      deletions: number;
      changes: number;
      status: string;
    }>;
    expect(
      files.map((file) => [file.filename, file.additions, file.deletions, file.changes]),
    ).toEqual(
      data.repository.pullRequest.files.nodes.map(
        (file: { path: string; additions: number; deletions: number; changes: number }) => [
          file.path,
          file.additions,
          file.deletions,
          file.changes,
        ],
      ),
    );
    expect(files.map((file) => file.status)).toEqual(["added", "removed", "modified"]);
  });
});
