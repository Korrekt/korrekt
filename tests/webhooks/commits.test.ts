import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { announceCommit } from "../../src/api/v3/commit-events";
import { createWebhookSecretBox } from "../../src/webhooks/secrets";
import {
  NOW,
  SESSION_SECRET,
  target,
  lastHeaders,
  lastBody,
  startTarget,
  stopTarget,
  cleanup,
  fixture,
} from "./fixtures";

beforeAll(startTarget);
afterAll(stopTarget);
afterEach(cleanup);

describe("commits Korrekt makes", () => {
  test("reach a subscriber as a GitHub-shaped push", async () => {
    const { store, deps } = await fixture({ allowPrivate: true });
    const hook = {
      id: "987",
      url: `http://127.0.0.1:${target.port}/hook`,
      events: ["push"],
      active: true,
      secretCiphertext: "",
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    };
    await store.repo("acme/widgets").webhooks.put(hook, 0);

    const before = "a".repeat(40);
    const after = "b".repeat(40);
    announceCommit(deps, {
      repoKey: "acme/widgets",
      branch: "main",
      before,
      after,
      actor: {
        sub: "user-1",
        login: "octocat",
        name: "Octo Cat",
        email: "octocat@example.com",
      },
      message: "docs: say more",
      timestamp: NOW,
    });

    for (
      let attempt = 0;
      attempt < 50 && (await store.repo("acme/widgets").webhookDeliveries.list()).length === 0;
      attempt++
    ) {
      await Bun.sleep(10);
    }

    expect(lastHeaders.get("x-github-event")).toBe("push");
    const payload = JSON.parse(lastBody) as {
      ref: string;
      before: string;
      after: string;
      created: boolean;
      deleted: boolean;
      forced: boolean;
      compare: string;
      commits: Array<{ id: string }>;
      head_commit: { id: string; message: string } | null;
      pusher: { name: string; email: string };
      repository: { full_name: string };
    };
    expect(payload.ref).toBe("refs/heads/main");
    expect(payload.before).toBe(before);
    expect(payload.after).toBe(after);
    expect(payload.created).toBe(false);
    expect(payload.deleted).toBe(false);
    expect(payload.forced).toBe(false);
    expect(payload.compare).toBe(
      `http://github.localhost/acme/widgets/compare/${before}...${after}`,
    );
    expect(payload.commits.map((commit) => commit.id)).toEqual([after]);
    expect(payload.head_commit).toMatchObject({ id: after, message: "docs: say more" });
    expect(payload.pusher).toEqual({ name: "Octo Cat", email: "octocat@example.com" });
    // The dispatcher adds the repository, which is part of the push event's shape.
    expect(payload.repository.full_name).toBe("acme/widgets");
  });
});

describe("webhook secret storage", () => {
  test("round-trips a secret and refuses a changed ciphertext", async () => {
    const box = createWebhookSecretBox(SESSION_SECRET);
    const sealed = await box.seal("s3cret");
    expect(await box.open(sealed)).toBe("s3cret");
    expect(await box.open(`${sealed}x`)).toBeUndefined();
    expect(await box.open("")).toBeUndefined();
  });
});
