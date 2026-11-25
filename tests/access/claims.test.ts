import { afterEach, describe, expect, test } from "bun:test";
import {
  accessFromClaims,
  canAdminister,
  canRead,
  canWrite,
  isGroupAdmin,
} from "../../src/policy/access";
import { store, group, cleanup } from "./fixtures";

afterEach(cleanup);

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

  test("a person owns their own namespace, and a group key wins if one exists", async () => {
    const db = store();
    // 0075: `POST /user/repos` puts a login where a group key otherwise goes, so the login
    // has to be a namespace its own account can read, write and administer.
    const alice = await accessFromClaims(db, { login: "alice", groups: [] });
    expect(canWrite(alice, "alice/widgets")).toBe(true);
    expect(canRead(alice, "alice/widgets", { visibility: "private" })).toBe(true);
    expect(canAdminister(alice, "alice/widgets")).toBe(true);
    // Their namespace does not reach anybody else's, at any rung.
    expect(canRead(alice, "bob/widgets", { visibility: "private" })).toBe(false);
    expect(canRead(alice, "bob/widgets", { visibility: "organisation" })).toBe(false);

    // A group that holds the key is the namespace's owner, not the account whose login
    // happens to spell it.
    await group(db, "alice", { membershipSource: "korrekt", members: [], admins: ["someone"] });
    const shadowed = await accessFromClaims(db, { login: "alice", groups: [] });
    expect(canWrite(shadowed, "alice/widgets")).toBe(false);
    expect(canRead(shadowed, "alice/widgets", { visibility: "organisation" })).toBe(false);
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
