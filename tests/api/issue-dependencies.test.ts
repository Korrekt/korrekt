import { describe, expect, test } from "bun:test";

import { WIDGETS as widgets, createIssue, hiddenIssue, secondRepo, send } from "./cross-repo";
import { NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("issue dependencies (0082, 0110)", () => {
  test("a dependency is one row, and both directions read it", async () => {
    const { request } = await fixture();
    const waiting = (await createIssue(request, "acme/widgets", { title: "Waiting" })).number;
    const blocker = (await createIssue(request, "acme/widgets", { title: "In the way" })).number;

    const added = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: blocker,
    });
    expect(added.status).toBe(201);
    expect((await json(added)).number).toBe(blocker);

    const blockedBy = await json<Array<{ number: number }>>(
      await request(`${widgets}/issues/${waiting}/dependencies/blocked_by`),
    );
    expect(blockedBy.map((issue) => issue.number)).toEqual([blocker]);

    const blocking = await json<Array<{ number: number }>>(
      await request(`${widgets}/issues/${blocker}/dependencies/blocking`),
    );
    expect(blocking.map((issue) => issue.number)).toEqual([waiting]);

    const both = await json<{ blocked_by: unknown[]; blocking: unknown[] }>(
      await request(`${widgets}/issues/${waiting}/dependencies`),
    );
    expect(both.blocked_by).toHaveLength(1);
    expect(both.blocking).toEqual([]);
  });

  test("a repeated add is one row", async () => {
    const { request, store } = await fixture();
    const waiting = (await createIssue(request, "acme/widgets")).number;
    const blocker = (await createIssue(request, "acme/widgets")).number;
    for (let attempt = 0; attempt < 2; attempt++) {
      await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
        number: blocker,
      });
    }
    expect(await store.relations.touching("acme/widgets", waiting)).toHaveLength(1);
  });

  test("an issue cannot wait on itself, and an unknown blocker is refused by number", async () => {
    const { request } = await fixture();
    const waiting = (await createIssue(request, "acme/widgets")).number;

    const self = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: waiting,
    });
    expect(self.status).toBe(422);
    expect((await json<{ message: string }>(self)).message).toContain("itself");

    const missing = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: 999,
    });
    expect(missing.status).toBe(422);
    expect((await json<{ message: string }>(missing)).message).toContain("#999");
  });

  test("a cross-repository dependency is drawn on both issues", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const waiting = (await createIssue(request, "acme/widgets", { title: "Ship it" })).number;
    const blocker = (await createIssue(request, "acme/gears", { title: "Fix the lathe" })).number;

    const added = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: `acme/gears#${blocker}`,
    });
    expect(added.status).toBe(201);
    expect((await json(added)).repository).toBe("acme/gears");

    const blockedBy = await json<Array<{ number: number; repository: string; title: string }>>(
      await request(`${widgets}/issues/${waiting}/dependencies/blocked_by`),
    );
    expect(blockedBy).toHaveLength(1);
    expect(blockedBy[0]).toMatchObject({
      number: blocker,
      repository: "acme/gears",
      title: "Fix the lathe",
    });

    // The other end answers from its own pane, naming this repository.
    const blocking = await json<Array<{ number: number; repository: string }>>(
      await request(`/api/v3/repos/acme/gears/issues/${blocker}/dependencies/blocking`),
    );
    expect(blocking.map((row) => `${row.repository}#${row.number}`)).toEqual([
      `acme/widgets#${waiting}`,
    ]);

    // The `repo` field is the other spelling a client has, and names the same row.
    const repeated = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: blocker,
      repo: "acme/gears",
    });
    expect(repeated.status).toBe(201);
    expect(await built.store.relations.touching("acme/widgets", waiting)).toHaveLength(1);
  });

  test("a far end in a repository the caller cannot read is not drawn at all", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "other/secret", "private");
    await hiddenIssue(built, "other/secret", 2);
    const waiting = (await createIssue(request, "acme/widgets", { title: "Ship it" })).number;

    // The row exists, written by somebody who could see both ends.
    await built.store.relations.put({
      id: `blocks:other/secret#2>acme/widgets#${waiting}`,
      version: 1,
      kind: "blocks",
      fromScope: "other/secret",
      fromNumber: 2,
      toScope: "acme/widgets",
      toNumber: waiting,
      createdBy: "mallory",
      createdAt: NOW,
    });

    const blockedBy = await json<unknown[]>(
      await request(`${widgets}/issues/${waiting}/dependencies/blocked_by`),
    );
    expect(blockedBy).toEqual([]);
    const both = await json<{ blocked_by: unknown[]; blocking: unknown[] }>(
      await request(`${widgets}/issues/${waiting}/dependencies`),
    );
    expect(both).toEqual({ blocked_by: [], blocking: [] });
    // Not drawn is not deleted: the row is still there for a reader who may see both ends.
    expect(await built.store.relations.touching("acme/widgets", waiting)).toHaveLength(1);
  });

  test("a stranger may not point an issue at a repository they cannot see", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "other/secret", "private");
    await hiddenIssue(built, "other/secret", 2);
    const waiting = (await createIssue(request, "acme/widgets")).number;

    const refused = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: "other/secret#2",
    });
    // The same answer a repository that does not exist gets: the refusal must not map the
    // forge by turning 404 into something more specific.
    expect(refused.status).toBe(404);
    expect(await built.store.relations.touching("acme/widgets", waiting)).toEqual([]);
  });

  test("either end may withdraw the row, and withdrawing twice is not found", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const waiting = (await createIssue(request, "acme/widgets")).number;
    const blocker = (await createIssue(request, "acme/gears")).number;
    await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: `acme/gears#${blocker}`,
    });

    // The blocker's pane withdraws the relation without naming the blocked issue's repo.
    const withdrawn = await request(
      `/api/v3/repos/acme/gears/issues/${blocker}/dependencies/blocked_by/${waiting}?repo=acme/widgets`,
      { method: "DELETE" },
    );
    expect(withdrawn.status).toBe(204);
    expect(await built.store.relations.touching("acme/widgets", waiting)).toEqual([]);

    const again = await request(
      `${widgets}/issues/${waiting}/dependencies/blocked_by/${blocker}?repo=acme/gears`,
      { method: "DELETE" },
    );
    expect(again.status).toBe(404);
  });

  test("the audit entry names both ends, in the same write", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const waiting = (await createIssue(request, "acme/widgets")).number;
    const blocker = (await createIssue(request, "acme/gears")).number;
    await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: `acme/gears#${blocker}`,
    });
    await request(
      `${widgets}/issues/${waiting}/dependencies/blocked_by/${blocker}?repo=acme/gears`,
      { method: "DELETE" },
    );

    const rows = (await built.store.audit.list()).filter(
      (row) => row.action === "issue.dependency",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      scope: "acme/widgets",
      target: `acme/widgets#${waiting}`,
      detail: {
        blocked_by: `acme/gears#${blocker}`,
        blocked: `acme/widgets#${waiting}`,
        added: true,
      },
    });
    expect(rows[1]).toMatchObject({
      detail: {
        blocked_by: `acme/gears#${blocker}`,
        blocked: `acme/widgets#${waiting}`,
        added: false,
      },
    });
  });

  test("a number that names no issue and a body that names nothing are refused", async () => {
    const { request } = await fixture();
    const waiting = (await createIssue(request, "acme/widgets")).number;

    const unparseable = await send(
      request,
      `${widgets}/issues/${waiting}/dependencies/blocked_by`,
      { number: "not a reference" },
    );
    expect(unparseable.status).toBe(422);

    const badRepo = await send(request, `${widgets}/issues/${waiting}/dependencies/blocked_by`, {
      number: 1,
      repo: "not-a-repository",
    });
    expect(badRepo.status).toBe(422);
  });
});
