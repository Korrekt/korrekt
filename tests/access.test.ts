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

function group(
  db: ReturnType<typeof store>,
  key: string,
  extra: Partial<GroupRecord> = {},
): void {
  db.groups.put(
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

function repo(db: ReturnType<typeof store>, key: string, privateRepo: boolean): void {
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
  db.repositories.put(meta, 0);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("accessFromClaims", () => {
  test("a namespace only the claims name behaves exactly as before", () => {
    const db = store();
    const access = accessFromClaims(db, { login: "alice", groups: ["korrekt:acme:write"] });

    expect(canWrite(access, "acme/widgets")).toBe(true);
    expect(canRead(access, "acme/widgets", { private: true })).toBe(true);
    expect(canRead(access, "other/widgets", { private: true })).toBe(false);
  });

  test("an idp-managed group keeps claim access and ignores a stray roster", () => {
    const db = store();
    group(db, "acme", { membershipSource: "idp", members: ["mallory"], admins: ["mallory"] });

    const alice = accessFromClaims(db, { login: "alice", groups: ["korrekt:acme:read"] });
    expect(canRead(alice, "acme/widgets", { private: true })).toBe(true);
    expect(canWrite(alice, "acme/widgets")).toBe(false);

    // The roster is not consulted, in either direction.
    const mallory = accessFromClaims(db, { login: "mallory", groups: [] });
    expect(canRead(mallory, "acme/widgets", { private: true })).toBe(false);
  });

  test("a Korrekt-managed group ignores claims entirely and reads the roster", () => {
    const db = store();
    group(db, "acme", {
      membershipSource: "korrekt",
      members: ["reader"],
      admins: ["owner"],
    });

    const reader = accessFromClaims(db, { login: "reader", groups: [] });
    expect(canRead(reader, "acme/widgets", { private: true })).toBe(true);
    expect(canWrite(reader, "acme/widgets")).toBe(false);
    expect(isGroupAdmin(reader, "acme")).toBe(false);

    const owner = accessFromClaims(db, { login: "owner", groups: [] });
    expect(canWrite(owner, "acme/widgets")).toBe(true);
    expect(isGroupAdmin(owner, "acme")).toBe(true);

    // A claim that used to grant write is the thing the switch turns off.
    const claimed = accessFromClaims(db, { login: "ghost", groups: ["korrekt:acme:write"] });
    expect(canWrite(claimed, "acme/widgets")).toBe(false);
    expect(canRead(claimed, "acme/widgets", { private: true })).toBe(false);
  });

  test("an instance admin always wins", () => {
    const db = store();
    group(db, "acme", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    const admin = accessFromClaims(db, { login: "root", groups: ["korrekt:admin"] });

    expect(canWrite(admin, "acme/widgets")).toBe(true);
    expect(isGroupAdmin(admin, "any-group")).toBe(true);
  });

  test("the decision follows the store, so a removal takes effect immediately", () => {
    const db = store();
    group(db, "acme", { membershipSource: "korrekt", members: ["alice"], admins: ["owner"] });

    expect(canRead(accessFromClaims(db, { login: "alice", groups: [] }), "acme/x", {
      private: true,
    })).toBe(true);

    const record = db.groups.get("acme")!;
    db.groups.put({ ...record, members: [], version: record.version + 1 }, record.version);

    expect(canRead(accessFromClaims(db, { login: "alice", groups: [] }), "acme/x", {
      private: true,
    })).toBe(false);
  });
});

describe("team repository grants", () => {
  function team(
    db: ReturnType<typeof store>,
    grants: Array<{ repo: string; permission: "read" | "write" | "admin" }>,
    members = ["alice"],
  ): void {
    db.teams.put(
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

  test("a member gains the granted repository and nothing else", () => {
    const db = store();
    group(db, "acme", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    repo(db, "acme/widgets", true);
    repo(db, "acme/secrets", true);
    team(db, [{ repo: "acme/widgets", permission: "read" }]);

    const alice = accessFromClaims(db, { login: "alice", groups: [] });
    expect(canRead(alice, "acme/widgets", { private: true })).toBe(true);
    expect(canWrite(alice, "acme/widgets")).toBe(false);
    // A grant is one repository, not the group.
    expect(canRead(alice, "acme/secrets", { private: true })).toBe(false);
  });

  test("a write grant allows pushing, and membership is what makes it apply", () => {
    const db = store();
    group(db, "acme", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    repo(db, "acme/widgets", true);
    team(db, [{ repo: "acme/widgets", permission: "write" }], ["alice", "carol"]);

    expect(canWrite(accessFromClaims(db, { login: "alice", groups: [] }), "acme/widgets")).toBe(
      true,
    );
    // Not a member, no grant — even though the team has one.
    expect(
      canRead(accessFromClaims(db, { login: "bob", groups: [] }), "acme/widgets", {
        private: true,
      }),
    ).toBe(false);
  });

  test("a maintainer counts as a member without being in the member list", () => {
    const db = store();
    const record = db.teams.put(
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
      canRead(accessFromClaims(db, { login: "dana", groups: [] }), "acme/widgets", {
        private: true,
      }),
    ).toBe(true);
  });

  test("grants only ever add: a group this person may not write stays read-only", () => {
    const db = store();
    group(db, "acme", { membershipSource: "idp" });
    repo(db, "acme/widgets", true);
    team(db, [{ repo: "acme/widgets", permission: "read" }]);

    const alice = accessFromClaims(db, { login: "alice", groups: ["korrekt:acme:read"] });
    expect(canWrite(alice, "acme/widgets")).toBe(false);
    expect(canRead(alice, "acme/widgets", { private: true })).toBe(true);
  });
});

describe("visibleGroup", () => {
  test("a group is visible to its members, its admins and anyone who can read a repo in it", () => {
    const db = store();
    group(db, "acme", { membershipSource: "korrekt", members: ["reader"], admins: ["owner"] });
    group(db, "quiet", { membershipSource: "korrekt", members: [], admins: ["owner"] });
    repo(db, "quiet/private-thing", true);

    expect(visibleGroup(db, accessFromClaims(db, { login: "reader", groups: [] }), "acme")).toBe(
      true,
    );
    expect(visibleGroup(db, accessFromClaims(db, { login: "nobody", groups: [] }), "acme")).toBe(
      false,
    );
    expect(
      visibleGroup(db, accessFromClaims(db, { login: "nobody", groups: [] }), "quiet"),
    ).toBe(false);
  });
});
