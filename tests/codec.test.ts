import { describe, expect, test } from "bun:test";

import { concat, lengthDelimited, objectId, text, varint, varintField } from "./proto";

import { decodeHookRequest } from "../src/enroute/hooks/codec";
import { Reader } from "../src/enroute/hooks/wire";

const HEAD = "9f2c1b7e4a8d3c5f6b0e2a1d4c7f8b3e5a6d9c0f";
const TIP = "2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f";

describe("decodeHookRequest", () => {
  test("an empty body is not a call", () => {
    expect(decodeHookRequest(new Uint8Array(0))).toEqual({ kind: "unknown" });
  });

  test("authorize carries repo path, credential headers and access", () => {
    // AuthorizeRequest: repo_path=1, headers=2, access=3 (ACCESS_WRITE)
    const authorize = concat(
      text(1, "acme/widgets.git"),
      lengthDelimited(2, concat(text(1, "authorization"), text(2, "Basic eDp5"))),
      varintField(3, 2),
    );

    const call = decodeHookRequest(concat(lengthDelimited(1, authorize)));

    expect(call).toEqual({
      kind: "authorize",
      repoPath: "acme/widgets.git",
      access: "ACCESS_WRITE",
      headers: [{ name: "authorization", value: "Basic eDp5" }],
    });
  });

  test("pre_receive distinguishes a created ref by the absent old id", () => {
    // RefCommand: refname=1, old_object_id=2, new_object_id=3, force=4
    const command = concat(text(1, "refs/heads/feature/checkout"), objectId(3, TIP));
    const preReceive = concat(
      lengthDelimited(1, concat(text(1, "acme/widgets"))),
      text(2, "user-8471"),
      lengthDelimited(3, command),
    );

    const call = decodeHookRequest(concat(lengthDelimited(2, preReceive)));

    expect(call.kind).toBe("pre_receive");
    if (call.kind !== "pre_receive") return;

    expect(call.repoKey).toBe("acme/widgets");
    expect(call.actor).toBe("user-8471");
    expect(call.commands).toEqual([
      { refname: "refs/heads/feature/checkout", newObjectId: TIP, force: false },
    ]);
    // Absence, not emptiness, is what makes this a create.
    expect(call.commands[0]?.oldObjectId).toBeUndefined();
  });

  test("a delete arrives with force false — the trap the hook docs warn about", () => {
    // Only old_object_id is set. A policy that refuses force-pushes and nothing
    // else would let this through and delete a protected branch.
    const command = concat(text(1, "refs/heads/main"), objectId(2, HEAD));
    const preReceive = concat(
      lengthDelimited(1, concat(text(1, "acme/widgets"))),
      lengthDelimited(3, command),
    );

    const call = decodeHookRequest(concat(lengthDelimited(2, preReceive)));

    expect(call.kind).toBe("pre_receive");
    if (call.kind !== "pre_receive") return;

    const [only] = call.commands;
    expect(only?.oldObjectId).toBe(HEAD);
    expect(only?.newObjectId).toBeUndefined();
    expect(only?.force).toBe(false);
  });

  test("a force-push sets force", () => {
    const command = concat(
      text(1, "refs/heads/main"),
      objectId(2, HEAD),
      objectId(3, TIP),
      varintField(4, 1),
    );

    const call = decodeHookRequest(
      concat(
        lengthDelimited(
          2,
          concat(lengthDelimited(1, concat(text(1, "acme/widgets"))), lengthDelimited(3, command)),
        ),
      ),
    );

    expect(call.kind).toBe("pre_receive");
    if (call.kind !== "pre_receive") return;
    expect(call.commands[0]?.force).toBe(true);
  });

  test("post_receive is its own call, not pre_receive", () => {
    const postReceive = concat(
      lengthDelimited(1, concat(text(1, "acme/widgets"))),
      text(2, "user-8471"),
    );

    expect(decodeHookRequest(concat(lengthDelimited(3, postReceive))).kind).toBe("post_receive");
  });

  test("visible_refs carries the refnames it was asked about", () => {
    // VisibleRefsRequest: repo=1, actor=2, access=3, refnames=4, context=5
    const visibleRefs = concat(
      lengthDelimited(1, concat(text(1, "acme/widgets"))),
      text(2, "user-8471"),
      varintField(3, 1),
      text(4, "refs/heads/main"),
      text(4, "refs/tags/v1.2.0"),
    );

    const call = decodeHookRequest(concat(lengthDelimited(4, visibleRefs)));

    expect(call.kind).toBe("visible_refs");
    if (call.kind !== "visible_refs") return;

    expect(call.access).toBe("ACCESS_READ");
    expect(call.refnames).toEqual(["refs/heads/main", "refs/tags/v1.2.0"]);
  });

  test("an unknown field is skipped, not fatal", () => {
    // Enroute adding a field must not break every application at once, which
    // is why unknown fields are skipped rather than refused.
    const authorize = concat(
      text(1, "acme/widgets.git"),
      text(9, "a field this build has never heard of"),
      varintField(3, 1),
    );

    const call = decodeHookRequest(concat(lengthDelimited(1, authorize)));

    expect(call.kind).toBe("authorize");
    if (call.kind !== "authorize") return;
    expect(call.repoPath).toBe("acme/widgets.git");
    expect(call.access).toBe("ACCESS_READ");
  });
});

describe("Reader.tag", () => {
  test("a tag that does not fit 32 bits is refused, not aliased onto a real field", () => {
    // 2^32 + 8 wraps to field 1, wire 0 under a 32-bit `>>>`, which would make an invalid
    // tag indistinguishable from a valid one.
    const reader = new Reader(Uint8Array.from(varint(0x100000008)));
    expect(() => reader.tag()).toThrow("field tag exceeds 32 bits");
  });

  test("an ordinary tag still decodes", () => {
    const reader = new Reader(Uint8Array.from(varint((3 << 3) | 2)));
    expect(reader.tag()).toEqual({ field: 3, wire: 2 });
  });
});
