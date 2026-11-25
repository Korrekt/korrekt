import { afterEach, describe, expect, test } from "bun:test";
import { accessFromClaims, canRead, canWrite } from "../../src/policy/access";
import { NOW, store, group, repo, cleanup } from "./fixtures";

afterEach(cleanup);

describe("team repository grants", () => {
  async function team(
    db: ReturnType<typeof store>,
    grants: Array<{ repo: string; permission: "read" | "write" | "admin" }>,
    members = ["alice"],
  ): Promise<void> {
    await db.teams.put(
      {
        id: "acme/builders",
        version: 1,
        group: "acme",
        slug: "builders",
        name: "Builders",
        description: "",
        members,
        maintainers: [],
        repositories: grants,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
  }

  test("a member gains the granted repository and nothing else", async () => {
    const db = store();
    await group(db, "acme", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    await repo(db, "acme/widgets", true);
    await repo(db, "acme/secrets", true);
    await team(db, [{ repo: "acme/widgets", permission: "read" }]);

    const alice = await accessFromClaims(db, { login: "alice", groups: [] });
    expect(canRead(alice, "acme/widgets", { private: true })).toBe(true);
    expect(canWrite(alice, "acme/widgets")).toBe(false);
    // A grant is one repository, not the group.
    expect(canRead(alice, "acme/secrets", { private: true })).toBe(false);
  });

  test("a write grant allows pushing, and membership is what makes it apply", async () => {
    const db = store();
    await group(db, "acme", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    await repo(db, "acme/widgets", true);
    await team(db, [{ repo: "acme/widgets", permission: "write" }], ["alice", "carol"]);

    expect(
      canWrite(await accessFromClaims(db, { login: "alice", groups: [] }), "acme/widgets"),
    ).toBe(true);
    // Not a member, no grant — even though the team has one.
    expect(
      canRead(await accessFromClaims(db, { login: "bob", groups: [] }), "acme/widgets", {
        private: true,
      }),
    ).toBe(false);
  });

  test("a maintainer counts as a member without being in the member list", async () => {
    const db = store();
    const record = await db.teams.put(
      {
        id: "acme/builders",
        version: 1,
        group: "acme",
        slug: "builders",
        name: "Builders",
        description: "",
        members: [],
        maintainers: ["dana"],
        repositories: [{ repo: "acme/widgets", permission: "read" }],
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    void record;

    expect(
      canRead(await accessFromClaims(db, { login: "dana", groups: [] }), "acme/widgets", {
        private: true,
      }),
    ).toBe(true);
  });

  test("grants only ever add: a group this person may not write stays read-only", async () => {
    const db = store();
    await group(db, "acme", { membershipSource: "idp" });
    await repo(db, "acme/widgets", true);
    await team(db, [{ repo: "acme/widgets", permission: "read" }]);

    const alice = await accessFromClaims(db, { login: "alice", groups: ["korrekt:acme:read"] });
    expect(canWrite(alice, "acme/widgets")).toBe(false);
    expect(canRead(alice, "acme/widgets", { private: true })).toBe(true);
  });
});
