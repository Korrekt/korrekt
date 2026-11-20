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
