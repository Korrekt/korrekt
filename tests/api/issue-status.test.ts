import { describe, expect, test } from "bun:test";

import { ISSUE_STATUSES } from "../../src/store/types";

import { fixture, installCleanup, json } from "./fixtures";

installCleanup();

const base = "/api/v3/repos/acme/widgets";

type Request = Awaited<ReturnType<typeof fixture>>["request"];

const send = (request: Request, path: string, body: unknown, method = "POST") =>
  request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** `status` is optional on purpose: absent is Untriaged, and the key must not appear at all. */
type Issue = {
  number: number;
  node_id: string;
  status?: string;
};

async function createIssue(
  request: Request,
  body: Record<string, unknown> = {},
): Promise<{ status: number; issue: Issue }> {
  const response = await send(request, `${base}/issues`, { title: "Work", ...body });
  return { status: response.status, issue: await json<Issue>(response) };
}

describe("status on an issue", () => {
  test("each word on the ladder is stored and answered", async () => {
    const { request } = await fixture();

    for (const word of ISSUE_STATUSES) {
      const { status, issue } = await createIssue(request, { status: word });
      expect(status).toBe(201);
      expect(issue.status).toBe(word);

      const read = await json<Issue>(await request(`${base}/issues/${issue.number}`));
      expect(read.status).toBe(word);
    }
  });

  test("an issue with no status omits the key rather than sending null or maybe", async () => {
    const { request } = await fixture();
    const { issue } = await createIssue(request);

    expect("status" in issue).toBe(false);
    const read = await json<Record<string, unknown>>(
      await request(`${base}/issues/${issue.number}`),
    );
    expect("status" in read).toBe(false);
  });

  test("an unknown word is refused with the five it could have been", async () => {
    const { request } = await fixture();
    const expected = "status must be one of not_now, todo, in_progress, on_hold, in_review.";

    const created = await send(request, `${base}/issues`, { title: "x", status: "maybe" });
    expect(created.status).toBe(422);
    expect((await json<{ message: string }>(created)).message).toBe(expected);

    const { issue } = await createIssue(request);
    const patched = await send(
      request,
      `${base}/issues/${issue.number}`,
      { status: "investigating" },
      "PATCH",
    );
    expect(patched.status).toBe(422);
    expect((await json<{ message: string }>(patched)).message).toBe(expected);
    // The refusal left the record alone.
    expect("status" in (await json<Issue>(await request(`${base}/issues/${issue.number}`)))).toBe(
      false,
    );
  });

  test("null and an empty string clear the status back to Untriaged", async () => {
    const { request } = await fixture();
    const { issue } = await createIssue(request, { status: "on_hold" });

    for (const empty of [null, ""]) {
      await send(request, `${base}/issues/${issue.number}`, { status: "todo" }, "PATCH");
      const cleared = await json<Issue>(
        await send(request, `${base}/issues/${issue.number}`, { status: empty }, "PATCH"),
      );
      expect("status" in cleared).toBe(false);
    }
  });

  test("a status change is audited with what it was and what it became", async () => {
    const { request, store } = await fixture();
    const { issue } = await createIssue(request);

    const set = await send(request, `${base}/issues/${issue.number}`, { status: "todo" }, "PATCH");
    expect((await json<Issue>(set)).status).toBe("todo");

    await send(request, `${base}/issues/${issue.number}`, { status: "in_progress" }, "PATCH");
    // Setting the value it already has changes nothing, so it must not fill the audit log.
    await send(request, `${base}/issues/${issue.number}`, { status: "in_progress" }, "PATCH");
    await send(request, `${base}/issues/${issue.number}`, { status: null }, "PATCH");

    const rows = (await store.audit.list()).filter((row) => row.action === "issue.status");
    // Absent is Untriaged, and no record stores that word: a cleared end is omitted.
    expect(rows.map((row) => row.detail)).toEqual([
      { to: "todo" },
      { from: "todo", to: "in_progress" },
      { from: "in_progress" },
    ]);
    expect(rows.every((row) => row.target === `acme/widgets#${issue.number}`)).toBe(true);
  });
});

describe("status in GraphQL", () => {
  const update = async (
    request: Request,
    id: string,
    status: string | null | undefined,
  ): Promise<{ number: number; status: string | null }> => {
    const response = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "mutation($input: UpdateIssueInput!){updateIssue(input:$input){issue{number status}}}",
        variables: { input: { id, ...(status === undefined ? {} : { status }) } },
      }),
    });
    const body = await json<{
      data: { updateIssue: { issue: { number: number; status: string | null } } };
    }>(response);
    return body.data.updateIssue.issue;
  };

  test("the enum round-trips and null clears it", async () => {
    const { request, store } = await fixture();
    const { issue } = await createIssue(request);

    expect(await update(request, issue.node_id, "IN_PROGRESS")).toEqual({
      number: issue.number,
      status: "IN_PROGRESS",
    });

    const read = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){status}}}",
        variables: { owner: "acme", repo: "widgets", number: issue.number },
      }),
    });
    expect(await json(read)).toEqual({
      data: { repository: { issue: { status: "IN_PROGRESS" } } },
    });

    expect(await update(request, issue.node_id, null)).toEqual({
      number: issue.number,
      status: null,
    });
    // The GraphQL write is audited as the REST one is (0013).
    const rows = (await store.audit.list()).filter((row) => row.action === "issue.status");
    expect(rows.map((row) => row.detail)).toEqual([{ to: "in_progress" }, { from: "in_progress" }]);
  });
});
