import { describe, expect, test } from "bun:test";

import { KEY, SOURCE_REPO } from "./fixtures";
import { harness, run, snapshot } from "./support";

describe("import (0068)", () => {
  test("a dry run writes nothing and names the authors it cannot map", async () => {
    const h = await harness();
    const report = await run(h, true);

    expect(report.repository).toBe("would-create");
    expect(report.tallies.label.imported).toBe(2);
    expect(report.tallies.milestone.imported).toBe(1);
    expect(report.tallies.issue.imported).toBe(1);
    expect(report.tallies.issue.skipped).toBe(1);
    expect(report.tallies.comment.imported).toBe(2);
    expect(report.tallies.pull.imported).toBe(1);
    expect(report.tallies.review.imported).toBe(1);
    expect(report.tallies["review-comment"].imported).toBe(1);

    expect((await h.ledger.entries(SOURCE_REPO)).size).toBe(0);
    expect(await h.store.repositories.get(KEY)).toBeUndefined();
    const repo = h.store.repo(KEY);
    expect(await repo.labels.size()).toBe(0);
    expect(await repo.milestones.size()).toBe(0);
    expect(await repo.issues.size()).toBe(0);
    expect(await repo.comments.size()).toBe(0);
    expect(await repo.pulls.size()).toBe(0);
    expect(await repo.reviews.size()).toBe(0);
    expect(await repo.reviewComments.size()).toBe(0);
    expect(await repo.counters.size()).toBe(0);
    expect(await h.store.audit.size()).toBe(0);
    expect(h.enroute.created).toEqual([]);
    expect(h.enroute.fetches).toEqual([]);

    expect(report.unmappedAuthors.map((author) => author.login)).toEqual(["ghost"]);
    expect(report.unmappedAuthors[0]?.records).toBeGreaterThan(0);

    expect(report.wouldCreate).toContainEqual({ type: "label", id: "10", label: 'label "bug"' });
    expect(report.wouldCreate).toContainEqual({ type: "issue", id: "1001", label: "issue #1" });
    expect(report.wouldCreate).toContainEqual({ type: "pull", id: "1003", label: "pull #3" });
    expect(report.wouldCreate.some((record) => record.id === "1002")).toBe(false);
  });

  test("the first run imports labels, milestones, issues, comments and reviews", async () => {
    const h = await harness();
    const report = await run(h);

    expect(report.repository).toBe("created");
    expect(report.wouldCreate).toEqual([]);
    expect(h.enroute.created).toEqual([{ key: KEY, defaultBranch: "refs/heads/main" }]);
    expect(h.enroute.fetches).toHaveLength(1);
    expect(h.enroute.fetches[0]).toMatchObject({
      key: KEY,
      upstream: "https://git.example.com/acme/widgets.git",
      prefixes: ["refs/heads/", "refs/tags/"],
      credentials: { username: "x-access-token", password: "token" },
    });

    const meta = await h.store.repositories.get(KEY);
    expect(meta).toMatchObject({
      key: KEY,
      description: "Widgets, imported",
      private: false,
      defaultBranch: "main",
      createdAt: 900,
      createdBy: { login: "import" },
    });
    expect(await h.store.repo(KEY).protections.get("refs/heads/main")).toMatchObject({
      allowDirectPush: false,
      requiredApprovals: 0,
    });

    const repo = h.store.repo(KEY);
    const labels = await repo.labels.list();
    expect(labels.map((label) => label.name).sort()).toEqual(["bug", "docs"]);
    expect(labels.find((label) => label.name === "bug")).toMatchObject({
      color: "d73a4a",
      description: "Something is wrong",
    });

    expect(await repo.milestones.get("1")).toMatchObject({
      number: 1,
      title: "v1",
      state: "closed",
      dueOn: 1300,
      creator: { login: "alice" },
    });

    expect(await repo.issues.get("1")).toMatchObject({
      number: 1,
      title: "Closed but not forgotten",
      state: "closed",
      closedAt: 1400,
      createdAt: 1000,
      updatedAt: 1500,
      labels: ["bug"],
      milestone: 1,
      assignees: ["bob"],
      commentCount: 1,
      author: { login: "alice" },
    });
    expect(await repo.issues.get("2")).toBeUndefined();

    const comments = await repo.comments.list();
    const issueComment = comments.find((comment) => comment.subjectType === "issue");
    expect(issueComment).toMatchObject({
      subjectNumber: 1,
      body: "A real comment",
      createdAt: 1200,
      author: { login: "bob" },
    });
    expect(comments.filter((comment) => comment.subjectType === "pull")).toHaveLength(1);

    const pulls = await repo.pulls.list();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      number: 3,
      state: "merged",
      headRef: "feature/widget",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      mergedAt: 1600,
      mergedBy: { login: "alice" },
      mergeCommit: "c".repeat(40),
      labels: ["bug"],
      requestedReviewers: ["alice"],
      author: { login: "bob" },
    });

    const reviews = await repo.reviews.list();
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      pullNumber: 3,
      state: "approved",
      commitId: "a".repeat(40),
      submittedAt: 1580,
      author: { login: "alice" },
    });

    const reviewComments = await repo.reviewComments.list();
    expect(reviewComments).toHaveLength(1);
    expect(reviewComments[0]).toMatchObject({
      pullNumber: 3,
      path: "src/widget.ts",
      line: 12,
      side: "RIGHT",
      reviewId: reviews[0]?.id,
    });

    // Imported numbers are preserved and the next allocation must not reuse one.
    expect((await repo.counters.get("issue"))?.next).toBeGreaterThan(3);
    expect((await repo.counters.get("milestone"))?.next).toBeGreaterThan(1);
    expect(report.tallies.issue.skipped).toBe(1);
    expect(report.missingAccounts).toEqual(["alice", "bob"]);

    // 0038: the record and its audit entry are one write, so every imported record is
    // represented in the audit log as well as the ledger.
    const audits = await h.store.audit.list();
    expect(audits.some((entry) => entry.action === "import.repository")).toBe(true);
    expect(audits.filter((entry) => entry.action === "import.record").length).toBeGreaterThan(8);
  });

  test("a second run imports nothing again", async () => {
    const h = await harness();
    await run(h);
    const before = await snapshot(h.store);
    const ledgerBefore = (await h.ledger.entries(SOURCE_REPO)).size;

    const second = await run(h);
    expect(second.repository).toBe("exists");
    expect(await snapshot(h.store)).toBe(before);
    expect((await h.ledger.entries(SOURCE_REPO)).size).toBe(ledgerBefore);
    for (const tally of Object.values(second.tallies)) {
      expect(tally.imported).toBe(0);
      expect(tally.failed).toBe(0);
    }
    expect(second.tallies.issue.existing).toBe(1);
    expect(h.enroute.created).toHaveLength(1);
    // A completed fetch is not repeated: a rerun must not rewind branches pushed since.
    expect(h.enroute.fetches).toHaveLength(1);
  });
});
