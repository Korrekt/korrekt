import { afterEach, describe, expect, test } from "bun:test";
import { OLD, NEW, README, cleanup, contentsFixture, runs } from "./fixtures";

afterEach(cleanup);

describe("commits Korrekt makes announce themselves", () => {
  test("a contents write emits one push with both tips and starts the pipeline", async () => {
    const { store, request, of } = await contentsFixture();

    const written = await request("/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      body: JSON.stringify({
        message: "docs: say more",
        content: Uint8Array.from(new TextEncoder().encode("# widgets\nmore\n")).toBase64(),
        sha: README,
      }),
    });
    expect(written.status).toBe(200);

    const pushes = of("push");
    expect(pushes).toHaveLength(1);
    const data = pushes[0]!.data as {
      ref: string;
      before: string;
      after: string;
      commits: Array<{ id: string }>;
      head_commit: { id: string; message: string; author: { username: string } } | null;
      pusher: { name: string; email: string };
      compare: string;
    };
    expect(data.ref).toBe("refs/heads/main");
    expect(data.before).toBe(OLD);
    expect(data.after).toBe(NEW);
    expect(data.commits.map((commit) => commit.id)).toEqual([NEW]);
    expect(data.head_commit?.id).toBe(NEW);
    expect(data.head_commit?.message).toBe("docs: say more");
    expect(data.head_commit?.author.username).toBe("octocat");
    expect(data.pusher).toEqual({ name: "Octo Cat", email: "octocat@example.com" });
    expect(data.compare).toBe(`http://github.localhost/acme/widgets/compare/${OLD}...${NEW}`);

    const started = await runs(store, 1);
    expect(started).toHaveLength(1);
    expect(started[0]!.sha).toBe(NEW);
    expect(started[0]!.ref).toBe("refs/heads/main");
    expect(started[0]!.event).toBe("push");
  });

  test("a refused write announces nothing and starts nothing", async () => {
    const { store, request, events } = await contentsFixture();

    const stale = await request("/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      body: JSON.stringify({
        message: "docs: say more",
        content: Uint8Array.from(new TextEncoder().encode("# widgets\n")).toBase64(),
        sha: "f".repeat(40),
      }),
    });
    expect(stale.status).toBe(409);
    expect(events).toHaveLength(0);
    // The trigger is fire-and-forget; give it the same window a real one would have.
    await Bun.sleep(50);
    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });
});
