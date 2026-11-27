import { describe, expect, test } from "bun:test";

import { numericId } from "../../src/api/v3/helpers";
import { mintToken } from "../../src/enroute/hooks/token";
import type { ReviewCommentRecord } from "../../src/store/types";
import { COMMIT, FEATURE, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

/**
 * Applying a suggested change (0103): one commit on the pull's head branch, written
 * through the contents path every browser edit uses, audited as `review.suggestion`.
 */

const FILE = "src/hooks/reasons.ts";
const HEAD = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
const LATER = "const a = 1;\nconst b = 99;\nconst c = 3;\n";

async function withPull(options: { tip?: string; headSha?: string } = {}) {
  const tip = options.tip ?? COMMIT;
  const writes: Array<{ branch: string; message: string; commitId: string }> = [];
  const built = await fixture({
    refs: { "refs/heads/feature": tip },
    files: { [COMMIT]: { [FILE]: HEAD }, [FEATURE]: { [FILE]: LATER } },
    writable: true,
    writes,
  });
  const repo = built.store.repo("acme/widgets");
  await repo.pulls.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Change",
      body: "",
      state: "open",
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: options.headSha ?? tip,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );

  const comment = async (body: Record<string, unknown>) =>
    await built.request("/api/v3/repos/acme/widgets/pulls/1/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: FILE, line: 2, ...body }),
    });
  const apply = async (id: number, token?: string) =>
    await built.request(`/api/v3/repos/acme/widgets/pulls/1/suggestions/${id}/apply`, {
      method: "POST",
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });

  /** The file's text at a commit, read the way a client would. */
  const readAt = async (sha: string) => {
    const tree = await built.deps.enroute.listTree("acme/widgets", sha);
    const entry = tree.entries.find((item) => item.path === FILE);
    const object = await built.deps.enroute.getObject("acme/widgets", entry!.objectId);
    return new TextDecoder().decode(object.data);
  };
  const tipOf = async () => {
    const { refs } = await built.deps.enroute.listRefs("acme/widgets");
    return refs.find((ref) => ref.name === "refs/heads/feature")!.objectId;
  };

  return { ...built, repo, comment, apply, readAt, tipOf, writes };
}

const proposal = (lines: string) => `Both guards are one:\n\n\`\`\`suggestion\n${lines}\n\`\`\``;

describe("a suggestion is applied as one commit on the head branch (0103)", () => {
  test("a writer applies it, and the head's tree holds the replacement", async () => {
    const { comment, apply, readAt, tipOf, writes } = await withPull();
    const posted = await json<{ id: number }>(await comment({ body: proposal("const b = 20;") }));

    const applied = await apply(posted.id);
    expect(applied.status).toBe(201);
    const commit = (await json(applied)) as { sha: string; html_url: string };
    expect(commit.sha).toHaveLength(40);
    expect(commit.html_url).toContain(commit.sha);

    // One commit on the head, and not a rewrite of the branch.
    expect(await tipOf()).toBe(commit.sha);
    expect(await readAt(commit.sha)).toBe("const a = 1;\nconst b = 20;\nconst c = 3;\n");
    expect(writes).toHaveLength(1);
    // The message names the suggestion's author, the file and the range.
    expect(writes[0]?.message).toBe(`Apply suggestion from @octocat\n\n${FILE}:2-2`);
  });

  test("a suggestion written on a range replaces the range (0101)", async () => {
    const { comment, apply, readAt } = await withPull();
    const posted = await json<{ id: number }>(
      await comment({ body: proposal("const b = 2, c = 3;"), line: 3, start_line: 2 }),
    );
    const applied = await json<{ sha: string }>(await apply(posted.id));
    expect(await readAt(applied.sha)).toBe("const a = 1;\nconst b = 2, c = 3;\n");
  });

  test("a reader is refused, and nothing moves", async () => {
    const { comment, apply, tipOf } = await withPull();
    const posted = await json<{ id: number }>(await comment({ body: proposal("const b = 20;") }));
    const reader = mintToken(
      {
        sub: "user-2",
        login: "reader",
        groups: ["korrekt:acme:read"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-suggestion-reader",
      },
      "test-secret",
    );
    expect((await apply(posted.id, reader)).status).toBe(403);
    expect(await tipOf()).toBe(COMMIT);
  });

  test("a comment with no suggestion is refused, and says why", async () => {
    const { comment, apply } = await withPull();
    const posted = await json<{ id: number }>(await comment({ body: "Just a remark." }));
    const refused = await apply(posted.id);
    expect(refused.status).toBe(422);
    expect(((await json(refused)) as { message: string }).message).toContain("does not propose");
  });

  test("a range past the end of the file is refused, and names the lines", async () => {
    const { comment, apply, tipOf } = await withPull();
    const posted = await json<{ id: number }>(
      await comment({ body: proposal("const d = 4;"), line: 9, start_line: 8 }),
    );
    const refused = await apply(posted.id);
    expect(refused.status).toBe(422);
    const message = ((await json(refused)) as { message: string }).message;
    expect(message).toContain("lines 8-9");
    expect(message).toContain("has 3 lines");
    expect(await tipOf()).toBe(COMMIT);
  });

  test("a file that is gone from the head is refused", async () => {
    const { comment, apply } = await withPull();
    const posted = await json<{ id: number }>(
      await comment({ path: "src/hooks/gone.ts", body: proposal("const b = 20;") }),
    );
    const refused = await apply(posted.id);
    expect(refused.status).toBe(422);
    expect(((await json(refused)) as { message: string }).message).toContain("nothing to replace");
  });

  test("a head that moved under the anchor is refused as ambiguous", async () => {
    // The comment came with a review, so the record says which head it saw; the branch has
    // moved to a commit where line 2 is no longer the line it named.
    const built = await withPull({ tip: FEATURE, headSha: COMMIT });
    await built.repo.reviews.put(
      {
        id: "r-1",
        version: 1,
        pullNumber: 1,
        author: { sub: "user-1", login: "octocat" },
        state: "commented",
        body: "",
        commitId: COMMIT,
        submittedAt: NOW,
      },
      0,
    );
    const record: ReviewCommentRecord = {
      id: "c-1",
      version: 1,
      pullNumber: 1,
      reviewId: "r-1",
      author: { sub: "user-1", login: "octocat" },
      path: FILE,
      line: 2,
      body: proposal("const b = 20;"),
      createdAt: NOW,
    };
    await built.repo.reviewComments.put(record, 0);

    const refused = await built.apply(numericId("c-1"));
    expect(refused.status).toBe(422);
    const message = ((await json(refused)) as { message: string }).message;
    expect(message).toContain("head moved");
    expect(message).toContain("ambiguous");
    expect(await built.tipOf()).toBe(FEATURE);
  });

  test("the apply is audited, in the record the request wrote", async () => {
    const { comment, apply, store } = await withPull();
    const posted = await json<{ id: number }>(await comment({ body: proposal("const b = 20;") }));
    const applied = await json<{ sha: string }>(await apply(posted.id));

    const rows = (await store.audit.list()).filter((row) => row.action === "review.suggestion");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.scope).toBe("acme/widgets");
    expect(rows[0]?.actor.login).toBe("octocat");
    expect(rows[0]?.detail?.path).toBe(FILE);
    expect(rows[0]?.detail?.start_line).toBe(2);
    expect(rows[0]?.detail?.commit_id).toBe(applied.sha);
  });
});
