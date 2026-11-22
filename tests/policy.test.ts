import { describe, expect, test } from "bun:test";

import {
  encodePostReceiveResponse,
  encodePreReceiveResponse,
  encodeVisibleRefsResponse,
} from "../src/enroute/hooks/codec";
import { dispatchHook, type DispatchDeps } from "../src/enroute/hooks/dispatch";
import type { ProtectionRecord } from "../src/store/types";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const protection: ProtectionRecord = {
  id: "refs/heads/main",
  pattern: "refs/heads/main",
  allowDirectPush: false,
  blockForce: true,
  blockDelete: true,
  requiredApprovals: 0,
  dismissStale: true,
  requireUpToDate: true,
  version: 1,
};

function deps(): DispatchDeps {
  return {
    authorize: { tokenSecret: "secret" },
    now: 1_700_000_000,
    policy: {
      protections: (key) => (key === "acme/widgets" ? [protection] : []),
      defaultBranch: () => "main",
      publicUrl: "http://github.localhost",
    },
  };
}

function preReceive(
  commands: Array<{
    refname: string;
    oldObjectId?: string;
    newObjectId?: string;
    force: boolean;
  }>,
) {
  return dispatchHook(
    {
      kind: "pre_receive",
      repoKey: "acme/widgets",
      actor: "user-1",
      commands,
      pushOptions: [],
      context: new Uint8Array(0),
    },
    deps(),
  );
}

describe("pre_receive policy", () => {
  test("a direct push to a protected branch is refused", async () => {
    const answer = await preReceive([
      { refname: "refs/heads/main", oldObjectId: OLD, newObjectId: NEW, force: false },
    ]);

    expect(answer).toEqual(
      encodePreReceiveResponse([
        {
          refname: "refs/heads/main",
          judgement: "JUDGEMENT_REFUSE",
          reason: "refs/heads/main is protected: open a pull request",
        },
      ]),
    );
  });

  test("a force-push is refused for its own reason", async () => {
    const answer = await preReceive([
      { refname: "refs/heads/main", oldObjectId: OLD, newObjectId: NEW, force: true },
    ]);

    expect(answer).toEqual(
      encodePreReceiveResponse([
        {
          refname: "refs/heads/main",
          judgement: "JUDGEMENT_REFUSE",
          reason: "refs/heads/main is protected: force-pushes are refused",
        },
      ]),
    );
  });

  test("a delete is refused before force is considered", async () => {
    const answer = await preReceive([
      { refname: "refs/heads/main", oldObjectId: OLD, force: false },
    ]);

    expect(answer).toEqual(
      encodePreReceiveResponse([
        {
          refname: "refs/heads/main",
          judgement: "JUDGEMENT_REFUSE",
          reason: "refs/heads/main is protected and cannot be deleted",
        },
      ]),
    );
  });

  test("the first create is allowed, and an unprotected branch is allowed", async () => {
    const answer = await preReceive([
      { refname: "refs/heads/main", newObjectId: NEW, force: false },
      { refname: "refs/heads/feature/x", oldObjectId: OLD, newObjectId: NEW, force: false },
    ]);

    expect(answer).toEqual(
      encodePreReceiveResponse([
        { refname: "refs/heads/main", judgement: "JUDGEMENT_ALLOW" },
        { refname: "refs/heads/feature/x", judgement: "JUDGEMENT_ALLOW" },
      ]),
    );
  });

  test("every command gets a judgement, including one nobody matched", async () => {
    const answer = await preReceive([
      { refname: "refs/tags/v1", oldObjectId: OLD, newObjectId: NEW, force: false },
      { refname: "refs/heads/main", oldObjectId: OLD, newObjectId: NEW, force: false },
    ]);

    expect(answer).toEqual(
      encodePreReceiveResponse([
        { refname: "refs/tags/v1", judgement: "JUDGEMENT_ALLOW" },
        {
          refname: "refs/heads/main",
          judgement: "JUDGEMENT_REFUSE",
          reason: "refs/heads/main is protected: open a pull request",
        },
      ]),
    );
  });
});

describe("visible_refs and post_receive", () => {
  test("internal refs are hidden and everything else is kept", async () => {
    const answer = await dispatchHook(
      {
        kind: "visible_refs",
        repoKey: "acme/widgets",
        actor: "user-1",
        access: "ACCESS_READ",
        refnames: ["refs/heads/main", "refs/korrekt/queue/1"],
        context: new Uint8Array(0),
      },
      deps(),
    );

    expect(answer).toEqual(encodeVisibleRefsResponse(["refs/heads/main"]));
  });

  test("a pushed feature branch is invited to open a pull request", async () => {
    const answer = await dispatchHook(
      {
        kind: "post_receive",
        repoKey: "acme/widgets",
        actor: "user-1",
        commands: [
          { refname: "refs/heads/main", oldObjectId: OLD, newObjectId: NEW, force: false },
          { refname: "refs/heads/feature", newObjectId: NEW, force: false },
        ],
        pushOptions: [],
        context: new Uint8Array(0),
      },
      deps(),
    );

    expect(answer).toEqual(
      encodePostReceiveResponse([
        "Open a pull request: http://github.localhost/acme/widgets/compare/feature",
      ]),
    );
  });
});
