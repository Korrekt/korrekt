import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  accessFromClaims,
  canRead,
  canWrite,
  isGroupAdmin,
  visibleGroup,
} from "../src/policy/access";
import { createJsonlStore } from "../src/store/store";
import type { GroupRecord, RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;
const dirs: string[] = [];

function store() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-access-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

async function group(
  db: ReturnType<typeof store>,
  key: string,
  extra: Partial<GroupRecord> = {},
): Promise<void> {
  await db.groups.put(
    {
      id: key,
      version: 1,
      key,
      name: key,
      description: "",
      createdAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      ...extra,
    },
    0,
  );
}

async function repo(
  db: ReturnType<typeof store>,
  key: string,
  privateRepo: boolean,
): Promise<void> {
  const meta: RepositoryMeta = {
    id: key,
    key,
    description: "",
    private: privateRepo,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  await db.repositories.put(meta, 0);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("accessFromClaims", () => {
  test("a namespace only the claims name behaves exactly as before", async () => {
    const db = store();
    const access = await accessFromClaims(db, {
      login: "alice",
      groups: ["korrekt:acme:write"],
    });

    expect(canWrite(access, "acme/widgets")).toBe(true);
    expect(canRead(access, "acme/widgets", { private: true })).toBe(true);
    expect(canRead(access, "other/widgets", { private: true })).toBe(false);
  });

  test("an idp-managed group keeps claim access and ignores a stray roster", async () => {
    const db = store();
    await group(db, "acme", {
      membershipSource: "idp",
      members: ["mallory"],
      admins: ["mallory"],
    });

    const alice = await accessFromClaims(db, { login: "alice", groups: ["korrekt:acme:read"] });
    expect(canRead(alice, "acme/widgets", { private: true })).toBe(true);
    expect(canWrite(alice, "acme/widgets")).toBe(false);

    // The roster is not consulted, in either direction.
    const mallory = await accessFromClaims(db, { login: "mallory", groups: [] });
    expect(canRead(mallory, "acme/widgets", { private: true })).toBe(false);
  });

  test("a Korrekt-managed group ignores claims entirely and reads the roster", async () => {
    const db = store();
    await group(db, "acme", {
      membershipSource: "korrekt",
      members: ["reader"],
      admins: ["owner"],
    });

    const reader = await accessFromClaims(db, { login: "reader", groups: [] });
    expect(canRead(reader, "acme/widgets", { private: true })).toBe(true);
    expect(canWrite(reader, "acme/widgets")).toBe(false);
    expect(isGroupAdmin(reader, "acme")).toBe(false);

    const owner = await accessFromClaims(db, { login: "owner", groups: [] });
    expect(canWrite(owner, "acme/widgets")).toBe(true);
    expect(isGroupAdmin(owner, "acme")).toBe(true);

    // A claim that used to grant write is the thing the switch turns off.
    const claimed = await accessFromClaims(db, { login: "ghost", groups: ["korrekt:acme:write"] });
    expect(canWrite(claimed, "acme/widgets")).toBe(false);
    expect(canRead(claimed, "acme/widgets", { private: true })).toBe(false);
  });

  test("an instance admin always wins", async () => {
    const db = store();
    await group(db, "acme", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    const admin = await accessFromClaims(db, { login: "root", groups: ["korrekt:admin"] });

    expect(canWrite(admin, "acme/widgets")).toBe(true);
    expect(isGroupAdmin(admin, "any-group")).toBe(true);
  });

  test("the decision follows the store, so a removal takes effect immediately", async () => {
    const db = store();
    await group(db, "acme", {
      membershipSource: "korrekt",
      members: ["alice"],
      admins: ["owner"],
    });

    expect(
      canRead(await accessFromClaims(db, { login: "alice", groups: [] }), "acme/x", {
        private: true,
      }),
    ).toBe(true);

    const record = (await db.groups.get("acme"))!;
    await db.groups.put({ ...record, members: [], version: record.version + 1 }, record.version);

    expect(
      canRead(await accessFromClaims(db, { login: "alice", groups: [] }), "acme/x", {
        private: true,
      }),
    ).toBe(false);
  });
});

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

describe("visibleGroup", () => {
  test("a group is visible to its members, its admins and anyone who can read a repo in it", async () => {
    const db = store();
    await group(db, "acme", {
      membershipSource: "korrekt",
      members: ["reader"],
      admins: ["owner"],
    });
    await group(db, "quiet", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    await repo(db, "quiet/private-thing", true);

    expect(
      await visibleGroup(db, await accessFromClaims(db, { login: "reader", groups: [] }), "acme"),
    ).toBe(true);
    expect(
      await visibleGroup(db, await accessFromClaims(db, { login: "nobody", groups: [] }), "acme"),
    ).toBe(false);
    expect(
      await visibleGroup(db, await accessFromClaims(db, { login: "nobody", groups: [] }), "quiet"),
    ).toBe(false);
  });
});
