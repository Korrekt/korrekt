import { afterEach, describe, expect, test } from "bun:test";
import { mirrorPushRefusal } from "../../src/api/v3/mirror";
import type { RefFetchOutcome } from "../../src/enroute/api/client";
import { UPSTREAM, PASSWORD, cleanup, harness, json, CONFIGURE } from "./fixtures";

afterEach(cleanup);

describe("pull mirroring (D44)", () => {
  test("setting a mirror records it, and the API never returns the credentials", async () => {
    const { request, mirror } = await harness();

    const response = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.upstream).toBe(UPSTREAM);
    expect(body.prefixes).toEqual(["refs/heads/", "refs/tags/"]);
    expect(body.interval_seconds).toBe(900);
    // The only signal a credential exists: has_credentials, never the credential.
    expect(body.has_credentials).toBe(true);
    // The mirror is what makes the repository read-only for clients, so the state says so.
    expect(body.read_only).toBe(true);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);

    // On the record, so the fetch can hand it to Enroute.
    const record = await mirror();
    expect(record?.upstream).toBe(UPSTREAM);
    expect(record?.credentials).toEqual({
      kind: "basic",
      username: "x-access-token",
      password: PASSWORD,
    });
    expect(record?.lastRun).toBeUndefined();

    const state = await request("/api/v3/repos/acme/widgets/mirror");
    expect(state.status).toBe(200);
    const read = await state.text();
    expect(read).toContain(UPSTREAM);
    expect(read).not.toContain(PASSWORD);
  });

  test("a push to a mirrored repository is refused with the upstream named", () => {
    // The authorize hook is where every write is answered, so this is the copy it returns as
    // DENIAL_FORBIDDEN's `help`; git prints `help` as `remote:` lines on the failed push.
    // Refusing is what D44 requires: accepting the push would let the next fetch rewind it.
    const message = mirrorPushRefusal(UPSTREAM);

    expect(message).toContain(UPSTREAM);
    expect(message).toContain("read-only mirror");
    // It says what to do instead, not only that the push failed.
    expect(message).toContain("Push there");
    expect(message).toContain("clear the mirror");
  });

  test("a fetch records a rejected ref and still reports the refs that landed", async () => {
    const { request, setFetch, calls, mirror } = await harness();

    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    // One ref lands, one is refused, one is deleted. A mirror that stopped on the bad ref
    // would stay stale forever, so the refusal is an outcome and not a failed call.
    setFetch(async () => [
      { ref: "refs/heads/main", status: "STATUS_UPDATED", newObjectId: "a".repeat(40) },
      {
        ref: "refs/heads/rewritten",
        status: "STATUS_REJECTED",
        message: "the ref moved while the fetch ran",
      },
      { ref: "refs/tags/gone", status: "STATUS_DELETED", oldObjectId: "b".repeat(40) },
    ]);

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.outcome.changed).toEqual([
      { ref: "refs/heads/main", change: "updated" },
      { ref: "refs/tags/gone", change: "deleted" },
    ]);
    expect(body.outcome.rejected).toEqual([
      { ref: "refs/heads/rewritten", message: "the ref moved while the fetch ran" },
    ]);
    expect(body.last_run.rejected).toEqual([
      { ref: "refs/heads/rewritten", message: "the ref moved while the fetch ran" },
    ]);
    expect(body.consecutive_failures).toBe(0);

    // The call carried the configuration, and the credential Enroute needs, once per fetch.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.upstream).toBe(UPSTREAM);
    expect(calls[0]?.prefixes).toEqual(["refs/heads/", "refs/tags/"]);
    expect(calls[0]?.credentials).toEqual({
      username: "x-access-token",
      password: PASSWORD,
    });
    expect((await mirror())?.lastRun?.rejected).toHaveLength(1);
  });

  // An upstream that calls its default branch `master`, mirrored into a repository created
  // as `main`: without adopting it, HEAD points at a ref that does not exist and a clone
  // checks out nothing.
  test("a fetch adopts the upstream's default branch when this repository's is absent", async () => {
    const { request, setFetch, store, enrouteDefaultBranch } = await harness();

    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    setFetch(async () => [
      { ref: "refs/heads/master", status: "STATUS_UPDATED", newObjectId: "c".repeat(40) },
    ]);

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect((await json(response)).outcome.default_branch).toBe("master");
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("master");

    // Adopting is not enough: Enroute's HEAD has to move too, and the only way is to create
    // the repository again with the branch the fetch brought. Without that, `git clone`
    // warns that HEAD refers to a nonexistent ref and checks nothing out.
    expect(enrouteDefaultBranch()).toBe("refs/heads/master");
  });

  test("a fetch leaves the default branch alone when this repository's exists", async () => {
    const { request, setFetch, store } = await harness();

    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    setFetch(async () => [
      { ref: "refs/heads/main", status: "STATUS_UPDATED", newObjectId: "d".repeat(40) },
      { ref: "refs/heads/master", status: "STATUS_UPDATED", newObjectId: "e".repeat(40) },
    ]);

    await request("/api/v3/repos/acme/widgets/mirror/fetch", { method: "POST" });
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("main");
  });

  test("a second fetch for the same repository while one is in flight is refused, not queued", async () => {
    const { request, setFetch } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    // Skipped, not queued: the next tick is soon enough, and two fetches writing the same
    // refs would only duplicate the work. The route answers 409 so a person learns it.
    let release: (outcomes: RefFetchOutcome[]) => void = () => {};
    let started = () => {};
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    setFetch(async () => {
      started();
      return await new Promise<RefFetchOutcome[]>((resolve) => {
        release = resolve;
      });
    });

    const first = request("/api/v3/repos/acme/widgets/mirror/fetch", { method: "POST" });
    await began;

    const second = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(second.status).toBe(409);
    expect((await json(second)).message).toContain("already running");

    release([{ ref: "refs/heads/main", status: "STATUS_UPDATED" }]);
    expect((await first).status).toBe(200);
  });

  test("an unreachable upstream is a recorded error, not a stale mirror that looks current", async () => {
    const { request, setFetch, mirror } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    setFetch(async () => {
      throw new Error("UNAVAILABLE: connection refused");
    });

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(502);
    expect((await json(response)).message).toContain("failed");

    const record = await mirror();
    expect(record?.lastRun?.error).toContain("connection refused");
    expect(record?.consecutiveFailures).toBe(1);
  });
});
