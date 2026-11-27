import { describe, expect, test } from "bun:test";

import { COMMIT, NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

/**
 * A branch may require every review thread resolved (0102).
 *
 * The gate counts thread roots, so a resolved root closes its whole conversation and a
 * reply is never a thread of its own. The refusal sits between approvals and checks: it is
 * its own sentence, and no review answers it.
 */

interface MergeJson {
  mergeable: boolean;
  mergeable_state: string;
  message: string;
  review_decision: string | null;
  requirements: Array<{
    key: string;
    label: string;
    need: number;
    have: number;
    satisfied: boolean;
  }>;
}

async function withPull() {
  const built = await fixture();
  await built.store.repo("acme/widgets").pulls.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Change",
      body: "",
      state: "open",
      draft: false,
      author: { sub: "user-alice", login: "alice" },
      headRef: "feature",
      headSha: COMMIT,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
    } as never,
    0,
  );

  const json_ = { "content-type": "application/json" };
  const protect = async (body: Record<string, unknown>) => {
    const response = await built.request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: json_,
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return response;
  };
  const comment = async (body: Record<string, unknown> = {}) => {
    const response = await built.request("/api/v3/repos/acme/widgets/pulls/1/comments", {
      method: "POST",
      headers: json_,
      body: JSON.stringify({ path: "src/hooks/reasons.ts", line: 9, body: "Why?", ...body }),
    });
    expect(response.status).toBe(201);
    return await json<{ id: number }>(response);
  };
  const resolve = async (id: number, resolved: boolean) =>
    await built.request(`/api/v3/repos/acme/widgets/pulls/comments/${id}`, {
      method: "PATCH",
      headers: json_,
      body: JSON.stringify({ resolved }),
    });
  const gate = async () =>
    await json<MergeJson>(await built.request("/api/v3/repos/acme/widgets/pulls/1/merge"));

  return { ...built, protect, comment, resolve, gate };
}

describe("a branch may require resolved threads (0102)", () => {
  test("an unresolved thread blocks the merge, and the sentence names its anchor", async () => {
    const { protect, comment, gate, request } = await withPull();
    await protect({ require_thread_resolution: true });
    await comment({ start_line: 9, line: 12 });

    const status = await gate();
    expect(status.mergeable).toBe(false);
    expect(status.mergeable_state).toBe("blocked");
    expect(status.message).toBe("1 review thread is unresolved: src/hooks/reasons.ts:9-12");

    // A conversation is not a verdict (0076): the review decision is untouched, and the
    // branch asks for no approval at all.
    expect(status.review_decision).toBeNull();

    const row = status.requirements.find((requirement) => requirement.key === "threads");
    expect(row).toMatchObject({ satisfied: false, need: 1, have: 0 });

    // The pane reads the requirements route first, so it must answer the same row — and
    // must not offer it as a capacity a review can choose.
    const evaluated = await json<{
      requirements: Array<{ key: string; satisfied: boolean; viewerEligible: boolean }>;
    }>(await request("/api/v3/repos/acme/widgets/pulls/1/requirements"));
    const listed = evaluated.requirements.find((requirement) => requirement.key === "threads");
    expect(listed).toMatchObject({ satisfied: false });
    expect(listed?.viewerEligible).toBe(false);
  });

  test("resolving the thread lets the same pull through", async () => {
    const { protect, comment, resolve, gate } = await withPull();
    await protect({ require_thread_resolution: true });
    const root = await comment();

    expect((await resolve(root.id, true)).status).toBe(200);
    const status = await gate();
    expect(status.mergeable).toBe(true);
    expect(status.message).toBe("Ready to merge");
    expect(status.requirements.find((requirement) => requirement.key === "threads")).toMatchObject({
      satisfied: true,
      need: 1,
      have: 1,
    });
  });

  test("a thread with replies is one thread, resolved or not", async () => {
    const { protect, comment, resolve, gate } = await withPull();
    await protect({ require_thread_resolution: true });
    const root = await comment();
    await comment({ body: "Agreed.", in_reply_to: root.id });
    await comment({ body: "Pushed a fix.", in_reply_to: root.id });

    const open = await gate();
    expect(open.message).toBe("1 review thread is unresolved: src/hooks/reasons.ts:9");

    // A reply carries no resolution of its own: the root closes the conversation, and the
    // replies do not keep it open.
    const reply = await comment({ body: "One more.", in_reply_to: root.id });
    expect((await resolve(reply.id, true)).status).toBe(200);
    expect((await gate()).mergeable).toBe(true);
  });

  test("a branch that does not ask ignores unresolved threads, flag sent false or absent", async () => {
    const off = await withPull();
    await off.protect({ require_thread_resolution: false });
    await off.comment();
    expect((await off.gate()).mergeable).toBe(true);
    expect((await off.gate()).requirements.some((r) => r.key === "threads")).toBe(false);

    // A rule stored before the flag existed (0102): absent means off, so it keeps the
    // behaviour it had and the row is not invented for it.
    const older = await withPull();
    await older.store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        version: 1,
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: true,
        requireUpToDate: true,
      } as never,
      0,
    );
    await older.comment();
    const status = await older.gate();
    expect(status.mergeable).toBe(true);
    expect(status.requirements.some((requirement) => requirement.key === "threads")).toBe(false);
  });

  test("the sentence names three threads and counts the rest", async () => {
    const { protect, comment, gate } = await withPull();
    await protect({ require_thread_resolution: true });
    for (const line of [9, 14, 20, 24]) await comment({ line });

    const status = await gate();
    expect(status.message).toBe(
      "4 review threads are unresolved: src/hooks/reasons.ts:9, src/hooks/reasons.ts:14, src/hooks/reasons.ts:20 and 1 more",
    );
  });

  test("the flag round-trips through the protection API, and the change is audited", async () => {
    const { protect, request } = await withPull();
    await protect({ require_thread_resolution: true });

    const branch = await json<{ required_conversation_resolution: { enabled: boolean } }>(
      await request("/api/v3/repos/acme/widgets/branches/main/protection"),
    );
    expect(branch.required_conversation_resolution.enabled).toBe(true);

    const listed = await json<Array<{ pattern: string; require_thread_resolution: boolean }>>(
      await request("/api/v3/repos/acme/widgets/protections"),
    );
    expect(listed[0]?.require_thread_resolution).toBe(true);

    // 0013: the rule and the record of it land in one transaction.
    const audit = await json<{
      audit_log: Array<{ action: string; detail: { require_thread_resolution: boolean } }>;
    }>(await request("/api/v3/orgs/acme/audit-log?action=protection.update"));
    expect(audit.audit_log[0]).toMatchObject({
      action: "protection.update",
      detail: { require_thread_resolution: true },
    });
  });

  test("the settings form writes the flag, and the merge pane lists the row", async () => {
    const built = await withPull();
    const cookie = await sessionCookie(built.app, {
      login: "octocat",
      sub: "user-1",
      groups: ["korrekt:acme:admin"],
    });

    const settings = await built.app.request("/acme/widgets/settings/branches", {
      headers: { cookie },
    });
    const formPage = await settings.text();
    expect(formPage).toContain('name="require_thread_resolution"');
    expect(formPage).toContain("Require every review thread resolved");

    const saved = await built.app.request("/acme/widgets/settings/protection", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        branch: "main",
        required_approvals: "0",
        require_thread_resolution: "1",
      }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);

    await built.comment({ line: 9 });
    // The pane reads the merge message and the requirements list, so the row has to draw
    // there without new markup (0102).
    const console_ = await built.app.request("/acme/widgets/pulls?selected=1", {
      headers: { cookie },
    });
    const page = await console_.text();
    expect(page).toContain("1 review thread is unresolved: src/hooks/reasons.ts:9");
    expect(page).toContain("All review threads resolved");
    expect(page).toContain("0 of 1 thread resolved");
  });
});
