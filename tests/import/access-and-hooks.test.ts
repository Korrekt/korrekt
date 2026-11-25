import { describe, expect, test } from "bun:test";

import { KEY, NOW } from "./fixtures";
import type { Harness } from "./support";
import { harness, run } from "./support";

describe("access and hooks travel with the repository (0068)", () => {
  async function withAccess(h: Harness): Promise<void> {
    // A group owner, so teams have somewhere to live. The harness's account is replaced.
    const account = await h.store.users.get("acme");
    if (account) await h.store.users.delete("acme", account.version);
    await h.store.groups.put(
      {
        id: "acme",
        key: "acme",
        version: 1,
        name: "Acme",
        description: "",
        createdAt: NOW,
        createdBy: { sub: "user-acme", login: "acme" },
      },
      0,
    );
    h.data.organisation = {
      key: "acme",
      name: "Acme",
      description: "Widgets and jigs",
      members: ["alice", "bob", "carol"],
      admins: ["bob"],
    };
    h.data.teams = [
      {
        id: "t1",
        slug: "reviewers",
        name: "Reviewers",
        description: "Reads everything",
        members: ["alice", "bob"],
        maintainers: ["bob"],
        permission: "write",
      },
    ];
    h.data.collaborators = [
      { login: "alice", permission: "write" },
      { login: "carol", permission: "admin" },
    ];
    h.data.hooks = [
      { id: "h1", url: "https://ci.example.com/hook", events: ["push", "issues"], active: true },
      { id: "h2", url: "https://chat.example.com/hook", events: ["fork"], active: true },
    ];
  }

  test("an organisation is created only when asked, with mapped people and an admin", async () => {
    const h = await harness();
    await withAccess(h);
    // Nothing here holds the name: the group has to come from the source organisation.
    const existing = (await h.store.groups.get("acme"))!;
    await h.store.groups.delete("acme", existing.version);

    const refused = await run(h, false, { createOwner: true }).catch((error: Error) => error);
    // bob is mapped and is an owner on the source, so no --owner-admin is needed.
    expect(refused).not.toBeInstanceOf(Error);
    const group = await h.store.groups.get("acme");
    expect(group).toMatchObject({
      membershipSource: "korrekt",
      members: ["alice", "bob"],
      admins: ["bob"],
      description: "Widgets and jigs",
    });
  });

  test("an organisation with no mapped owner is refused unless --owner-admin names one", async () => {
    const h = await harness();
    await withAccess(h);
    h.data.organisation!.admins = [];
    const group = (await h.store.groups.get("acme"))!;
    await h.store.groups.delete("acme", group.version);

    await expect(run(h, false, { createOwner: true })).rejects.toThrow("--owner-admin");
    expect(await h.store.groups.get("acme")).toBeUndefined();

    const report = await run(h, false, { createOwner: true, ownerAdmin: "bob" });
    expect(report.tallies.organisation.imported).toBe(1);
    expect((await h.store.groups.get("acme"))?.admins).toEqual(["bob"]);
  });

  test("a hook whose events this forge never emits is reported, not imported dead", async () => {
    const h = await harness();
    await withAccess(h);
    await run(h);

    const hooks = await h.store.repo(KEY).webhooks.list();
    expect(hooks.map((hook) => hook.url)).toEqual(["https://ci.example.com/hook"]);
    expect(hooks[0]).toMatchObject({
      events: ["push", "issues"],
      active: true,
      secretCiphertext: "",
    });
  });

  test("teams, collaborators and hooks arrive once, and a second run adds none", async () => {
    const h = await harness();
    await withAccess(h);

    const first = await run(h);
    expect(first.tallies.team.imported).toBe(1);
    expect(first.tallies.collaborator.imported).toBe(1);
    expect(first.tallies.collaborator.skipped).toBe(1);
    expect(first.tallies.webhook.imported).toBe(1);
    expect(first.tallies.webhook.skipped).toBe(1);
    expect(first.notes.some((note) => note.includes("without its secret"))).toBe(true);
    // carol is not in the author map: the grant is skipped and the login is named.
    expect(first.unmappedAuthors.map((author) => author.login)).toContain("carol");

    const team = await h.store.teams.get("acme/reviewers");
    expect(team).toMatchObject({
      group: "acme",
      members: ["alice", "bob"],
      maintainers: ["bob"],
      repositories: [{ repo: KEY, permission: "write" }],
    });
    const grant = await h.store.collaborators.get(`${KEY}:alice`);
    expect(grant).toMatchObject({ repo: KEY, login: "alice", permission: "write" });

    const second = await run(h);
    expect(second.tallies.team.existing).toBe(1);
    expect(second.tallies.collaborator.existing).toBe(1);
    expect(second.tallies.webhook.existing).toBe(1);
    expect(await h.store.teams.list()).toHaveLength(1);
    expect(await h.store.collaborators.list()).toHaveLength(1);
    expect(await h.store.repo(KEY).webhooks.list()).toHaveLength(1);
  });

  test("a dry run creates no access either", async () => {
    const h = await harness();
    await withAccess(h);
    const report = await run(h, true);
    expect(report.tallies.team.imported).toBe(1);
    expect(await h.store.teams.list()).toHaveLength(0);
    expect(await h.store.collaborators.list()).toHaveLength(0);
    expect(await h.store.repo(KEY).webhooks.list()).toHaveLength(0);
  });
});
