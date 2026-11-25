import { afterEach, describe, expect, test } from "bun:test";
import { NO_ACCESS, accessFromClaims, canRead, visibleGroup } from "../../src/policy/access";
import { visibilityOf, type Visibility } from "../../src/store/types";
import { NOW, store, group, repo, cleanup } from "./fixtures";

afterEach(cleanup);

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

describe("the visibility ladder", () => {
  /** A repository record as the ladder writes it. */
  const at = (visibility: Visibility) => ({ visibility, private: visibility !== "public" });

  test("each rung adds exactly one class of reader", async () => {
    const db = store();
    await group(db, "acme", {
      membershipSource: "korrekt",
      members: ["reader"],
      admins: ["owner"],
    });

    const anonymous = NO_ACCESS;
    const stranger = await accessFromClaims(db, { login: "stranger", groups: [] });
    const reader = await accessFromClaims(db, { login: "reader", groups: [] });
    const owner = await accessFromClaims(db, { login: "owner", groups: [] });
    // The callers in the order each rung adds one: anonymous, signed in, in the group,
    // able to write it.
    const callers = [anonymous, stranger, reader, owner];

    // Written as a row per caller so the ladder is read left to right: public admits
    // everyone, internal drops the anonymous request, organisation drops the stranger,
    // private keeps the group's writers and whoever the repository was granted to.
    const expected: Record<Visibility, boolean[]> = {
      public: [true, true, true, true],
      internal: [false, true, true, true],
      organisation: [false, false, true, true],
      private: [false, false, false, true],
    };

    for (const visibility of ["public", "internal", "organisation", "private"] as const) {
      expect({
        visibility,
        answers: callers.map((caller) => canRead(caller, "acme/widgets", at(visibility))),
      }).toEqual({ visibility, answers: expected[visibility] });
    }
  });

  test("a grant is what private leaves open, beside the group's writers", async () => {
    const db = store();
    await group(db, "acme", {
      membershipSource: "korrekt",
      members: ["reader"],
      admins: ["owner"],
    });
    await db.teams.put(
      {
        id: "acme/builders",
        version: 1,
        group: "acme",
        slug: "builders",
        name: "Builders",
        description: "",
        members: ["granted"],
        maintainers: [],
        repositories: [{ repo: "acme/widgets", permission: "read" }],
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const granted = await accessFromClaims(db, { login: "granted", groups: [] });
    const reader = await accessFromClaims(db, { login: "reader", groups: [] });
    expect(canRead(granted, "acme/widgets", at("private"))).toBe(true);
    expect(canRead(reader, "acme/widgets", at("private"))).toBe(false);
    expect(canRead(reader, "acme/widgets", at("organisation"))).toBe(true);
  });

  test("a record written before the ladder keeps the reach it had", () => {
    // True meant "the owning group may read it", which is `organisation` now. Reading it
    // as `private` would take access away on upgrade; reading it as `public` would give
    // it away.
    expect(visibilityOf({ private: true })).toBe("organisation");
    expect(visibilityOf({ private: false })).toBe("public");
    // No field at all is a repository metadata cannot vouch for: closed, not open.
    expect(visibilityOf({})).toBe("organisation");
  });
});
