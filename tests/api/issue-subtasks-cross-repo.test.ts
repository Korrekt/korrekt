import { describe, expect, test } from "bun:test";

import { NOW, fixture, installCleanup, json } from "./fixtures";
import {
  WIDGETS as widgets,
  createIssue,
  hiddenIssue,
  secondRepo,
  send,
  type Built,
} from "./cross-repo";

installCleanup();

type Issue = { number: number; parent: number | null; parent_ref: string | null };

/** A row written by someone who could see both ends, as the parent's own issue would. */
async function row(built: Built, parent: string, child: string): Promise<void> {
  const [from, to] = [parent.split("#"), child.split("#")];
  await built.store.relations.put({
    id: `subtask:${parent}>${child}`,
    version: 1,
    kind: "subtask",
    fromScope: from[0] ?? "",
    fromNumber: Number(from[1]),
    toScope: to[0] ?? "",
    toNumber: Number(to[1]),
    createdBy: "mallory",
    createdAt: NOW,
  });
}

describe("a subtask across repositories (0093, 0110)", () => {
  test("a subtask may live where the code it concerns does, and both panes read it", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const parent = await createIssue(request, "acme/widgets", { title: "The release" });
    const child = await createIssue(request, "acme/gears", {
      title: "Fix the lathe",
      parent: `acme/widgets#${parent.number}`,
    });

    const subtasks = await json<Array<{ number: number; repository: string; title: string }>>(
      await request(`${widgets}/issues/${parent.number}/subtasks`),
    );
    expect(subtasks).toHaveLength(1);
    expect(subtasks[0]).toMatchObject({
      number: child.number,
      repository: "acme/gears",
      title: "Fix the lathe",
    });

    const read = await json<Issue>(
      await request(`/api/v3/repos/acme/gears/issues/${child.number}`),
    );
    // The number is not this repository's, so only the full reference names the parent.
    expect(read.parent).toBeNull();
    expect(read.parent_ref).toBe(`acme/widgets#${parent.number}`);
  });

  test("the one-level rule holds across repositories", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const parent = await createIssue(request, "acme/widgets");
    const child = await createIssue(request, "acme/gears", {
      parent: `acme/widgets#${parent.number}`,
    });

    // A subtask may not itself be a parent of a child anywhere.
    const nested = await send(request, `${widgets}/issues`, {
      title: "Too deep",
      parent: `acme/gears#${child.number}`,
    });
    expect(nested.status).toBe(422);
    expect((await json<{ message: string }>(nested)).message).toContain(
      "a subtask cannot have subtasks",
    );

    // Nor may a parent become a child because its children live elsewhere.
    await createIssue(request, "acme/gears");
    const moved = await send(
      request,
      `${widgets}/issues/${parent.number}`,
      { parent: "acme/gears#2" },
      "PATCH",
    );
    expect(moved.status).toBe(422);
    expect((await json<{ message: string }>(moved)).message).toContain(
      "an issue that is a parent cannot become one",
    );
  });

  test("an unreadable parent is refused by name and never drawn", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "other/secret", "private");
    await hiddenIssue(built, "other/secret", 1);
    const child = await createIssue(request, "acme/widgets");

    const refused = await send(
      request,
      `${widgets}/issues/${child.number}`,
      { parent: "other/secret#1" },
      "PATCH",
    );
    expect(refused.status).toBe(422);
    expect((await json<{ message: string }>(refused)).message).toContain(
      "names a repository you cannot read",
    );

    // A row written while the reader could see both ends stops being drawn when they cannot.
    await row(built, "other/secret#1", `acme/widgets#${child.number}`);
    const read = await json<Issue>(await request(`${widgets}/issues/${child.number}`));
    expect(read.parent).toBeNull();
    expect(read.parent_ref).toBeNull();
  });

  test("a child in a repository the caller cannot read is not drawn", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "other/secret", "private");
    await hiddenIssue(built, "other/secret", 2);
    const parent = await createIssue(request, "acme/widgets");
    await row(built, `acme/widgets#${parent.number}`, "other/secret#2");

    expect(
      await json<unknown[]>(await request(`${widgets}/issues/${parent.number}/subtasks`)),
    ).toEqual([]);
    // Not drawn is not deleted.
    expect(await built.store.relations.touching("acme/widgets", parent.number)).toHaveLength(1);
  });

  test("the parent's side removes the relation, and the audit names both ends", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const parent = await createIssue(request, "acme/widgets");
    const child = await createIssue(request, "acme/gears", {
      parent: `acme/widgets#${parent.number}`,
    });

    const removed = await request(
      `/api/v3/repos/acme/widgets/issues/${parent.number}/subtasks/${child.number}?repo=acme/gears`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(204);
    expect(await built.store.relations.touching("acme/widgets", parent.number)).toEqual([]);

    const again = await request(
      `/api/v3/repos/acme/widgets/issues/${parent.number}/subtasks/${child.number}?repo=acme/gears`,
      { method: "DELETE" },
    );
    expect(again.status).toBe(404);

    const rows = (await built.store.audit.list()).filter((row) => row.action === "issue.parent");
    expect(rows.at(-1)?.detail).toMatchObject({
      parent: `acme/widgets#${parent.number}`,
      child: `acme/gears#${child.number}`,
      added: false,
    });
    // The child's pane also stops naming its parent.
    const read = await json<Issue>(
      await request(`/api/v3/repos/acme/gears/issues/${child.number}`),
    );
    expect(read.parent).toBeNull();
  });

  test("deleting a parent clears a child row that lives in another repository", async () => {
    const built = await fixture();
    const { request } = built;
    await secondRepo(built, "acme/gears", "organisation");
    const parent = await createIssue(request, "acme/widgets");
    const child = await createIssue(request, "acme/gears", {
      title: "Work in its own right",
      parent: `acme/widgets#${parent.number}`,
    });

    expect((await request(`${widgets}/issues/${parent.number}`, { method: "DELETE" })).status).toBe(
      204,
    );

    // A subtask is work, not a checklist item: the child survives, top-level.
    const read = await json<Issue>(
      await request(`/api/v3/repos/acme/gears/issues/${child.number}`),
    );
    expect(read.parent).toBeNull();
    expect(await built.store.relations.touching("acme/widgets", parent.number)).toEqual([]);
    expect(await built.store.relations.touching("acme/gears", child.number)).toEqual([]);
  });
});
