import { afterEach, describe, expect, test } from "bun:test";
import { NOW, cleanup, token, ADMIN, get, repository, fixture } from "./fixtures";

afterEach(cleanup);

describe("the admin API", () => {
  test("every admin route is not found for a caller who is not an admin", async () => {
    const { api } = await fixture();
    const routes = [
      "/admin/overview",
      "/admin/users",
      "/admin/groups",
      "/admin/repositories",
      "/admin/status",
    ];

    for (const route of routes) {
      const response = await api.request(get(route, []));
      expect(response.status).toBe(404);
    }
  });

  test("the overview counts the store and reports drift against the registry", async () => {
    const { api, dir } = await fixture();
    const response = await api.request(get("/admin/overview"));
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;

    expect(body.version).toBe("3.13.0");
    expect(body.store.data_dir).toBe(dir);
    expect(body.store.corruption).toBeNull();
    expect(typeof body.store.bytes).toBe("number");

    // One row per collection the store writes, with the issue log sized from disk.
    const rows = new Map<string, { count: number; bytes: number }>(
      body.store.records.map((row: any) => [row.name, row]),
    );
    expect(rows.get("repositories")?.count).toBe(2);
    expect(rows.get("repository.issues")?.count).toBe(1);
    expect(rows.get("repository.issues")?.bytes).toBeGreaterThan(0);

    const sizes = body.store.records.map((row: any) => row.bytes as number);
    expect([...sizes].sort((left, right) => right - left)).toEqual(sizes);

    expect(body.counts.repositories).toBe(2);
    expect(body.counts.issues).toBe(1);
    expect(body.counts.runs).toEqual({ total: 1, queued: 1, running: 0, failed: 0 });
    expect(body.counts.jobs).toEqual({ total: 2, queued: 1, running: 1, failed: 0 });

    expect(body.queue).toEqual({
      queued: 1,
      running: 1,
      stalled: 1,
      oldest_queued_at: NOW - 100,
      oldest_queued_run: "acme/widgets#7",
    });

    // `acme/api` is in the store but not the registry; nothing is only in the registry.
    expect(body.registry.missing_from_git).toEqual(["acme/api"]);
    expect(body.registry.missing_from_store).toEqual([]);
    expect(body.registry.repositories).toBe(1);

    expect(body.enroute.reachable).toBe(true);
    expect(body.enroute.error).toBeNull();
    expect(typeof body.application.bun).toBe("string");
  });

  test("a repository list carries both presence flags", async () => {
    const { api } = await fixture();
    const listed = (await (await api.request(get("/admin/repositories"))).json()) as any[];
    const byKey = new Map(listed.map((row) => [row.key, row]));

    expect(byKey.get("acme/widgets")).toMatchObject({ git_present: true, store_present: true });
    expect(byKey.get("acme/api")).toMatchObject({ git_present: false, store_present: true });
  });

  test("an unreachable Enroute is reported, not thrown", async () => {
    const { api } = await fixture({ enrouteFails: true });
    const response = await api.request(get("/admin/overview"));
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;
    expect(body.enroute.reachable).toBe(false);
    expect(body.enroute.error).toContain("ECONNREFUSED");
  });

  test("the people listing includes a login that only exists as an issue author", async () => {
    const { api } = await fixture();
    const body = (await (await api.request(get("/admin/users"))).json()) as any;

    const byLogin = new Map(body.users.map((row: any) => [row.login, row]));
    expect(body.total_count).toBe(body.users.length);
    expect([...byLogin.keys()]).toContain("ghost");
    expect(byLogin.get("ghost")).toMatchObject({
      repositories: 0,
      sessions: 0,
      groups: [],
      teams: [],
      created_at: new Date((NOW - 500) * 1000).toISOString(),
    });

    expect(byLogin.get("octocat")).toMatchObject({
      name: "Octo Cat",
      emails: 2,
      primary_email: "octo@example.com",
      verified: true,
      groups: ["acme"],
      teams: ["acme/builders"],
      // `octocat` created both repositories but owns neither: the acme group does.
      repositories: 0,
      sessions: 1,
      created_at: new Date((NOW - 1000) * 1000).toISOString(),
    });
  });

  test("the group listing reports where membership comes from and what it holds", async () => {
    const { api } = await fixture();
    const body = (await (await api.request(get("/admin/groups"))).json()) as any;
    const byKey = new Map(body.groups.map((row: any) => [row.key, row]));

    expect(body.total_count).toBe(2);
    expect(byKey.get("acme")).toMatchObject({
      membership_source: "korrekt",
      members: 2,
      admins: 1,
      teams: 1,
      repositories: 2,
    });
    expect(byKey.get("beta")).toMatchObject({ membership_source: "idp", members: 0, admins: 0 });
  });

  // The timers run hourly, which is the right cadence but a bad way to find out whether a
  // pass does what the settings say. This is the same code path, from the same process.
  test("maintenance runs the retention pass and the reaper on demand", async () => {
    const { api, store } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/maintenance", {
        method: "POST",
        headers: { authorization: `Bearer ${token(ADMIN)}` },
      }),
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;
    expect(body.retention).toMatchObject({ repositories: expect.any(Number), runs: 0 });
    // The queued run keeps its jobs (retention never touches a live run), and the reaper
    // re-queues the job whose lease expired rather than leaving it running forever.
    expect(body.reap).toMatchObject({ requeued: 1 });
    expect((await store.repo("acme/widgets").jobs.get("lint"))?.status).toBe("queued");
  });

  test("maintenance is not found for a caller who is not an admin", async () => {
    const { api } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/maintenance", {
        method: "POST",
        headers: { authorization: `Bearer ${token([])}` },
      }),
    );
    expect(response.status).toBe(404);
  });
});
