import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { COMMIT, FEATURE, NOW, README, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("REST tier 1", () => {
  test("rejects a request with no token", async () => {
    const { app } = await fixture();
    const response = await app.request("/api/v3/user");
    expect(response.status).toBe(401);
    expect(response.headers.get("x-oauth-scopes")).toContain("repo");
  });

  test("advertises the scopes `gh auth login` demands", async () => {
    const { app, token } = await fixture();

    // `gh auth login --with-token` issues exactly this request — a GET of the API
    // base — and refuses the token unless `X-OAuth-Scopes` lists both `repo` and
    // `read:org`. `read:org` is not decoration: `/user/orgs` and
    // `/orgs/:org/teams` are served, so a token really can read them.
    const response = await app.request("/repositories", {
      headers: { host: "api.github.localhost", authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    const scopes = (response.headers.get("x-oauth-scopes") ?? "")
      .split(",")
      .map((scope) => scope.trim());
    expect(scopes).toContain("repo");
    expect(scopes).toContain("read:org");
  });

  test("advertises the scope an operation accepts, so a refusal can explain itself", async () => {
    const { app, request } = await fixture();

    const repository = await request("/api/v3/repos/acme/widgets");
    expect(repository.headers.get("x-accepted-oauth-scopes")).toBe("repo");

    // The server's identity needs no scope; the caller's own profile needs `user`, because
    // a token minted only to read repositories must not edit the account (0069).
    expect((await request("/api/v3/meta")).headers.get("x-accepted-oauth-scopes")).toBe("");
    expect((await request("/api/v3/user")).headers.get("x-accepted-oauth-scopes")).toBe("user");
    // Reading the caller's inbox is about the caller, not a repository.
    const inbox = await request("/api/v3/notifications");
    expect(inbox.status).toBe(200);
    expect(inbox.headers.get("x-accepted-oauth-scopes")).toBe("");

    // A scope the operation needs is named even on a 401, and a hook has its own scope
    // rather than the repository one it would inherit by looking like a repository route.
    const anonymous = await app.request("/api/v3/user/repos");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("x-accepted-oauth-scopes")).toBe("repo");
    expect(
      (await request("/api/v3/repos/acme/widgets/hooks")).headers.get("x-accepted-oauth-scopes"),
    ).toBe("admin:repo_hook");
  });

  test("serves the viewer, meta and rate limit", async () => {
    const { request } = await fixture();

    const user = await request("/api/v3/user");
    expect(user.status).toBe(200);
    expect((await json(user)).login).toBe("octocat");

    const meta = await request("/api/v3/meta");
    expect((await json(meta)).installed_version).toBe("3.13.0");

    const rate = await request("/api/v3/rate_limit");
    expect((await json(rate)).resources.core.limit).toBe(5000);
  });

  test("serves a repository and its contents, with an ETag", async () => {
    const { request } = await fixture();

    const repo = await request("/api/v3/repos/acme/widgets");
    expect(repo.status).toBe(200);
    const body = await json(repo);
    expect(body.full_name).toBe("acme/widgets");
    expect(body.default_branch).toBe("main");
    expect(body.permissions.push).toBe(true);

    // `gh` treats null as unknown, so these must be the answers this forge gives: squash
    // is the only merge (0020), and none of the unimplemented conveniences claim otherwise.
    expect(body.has_pull_requests).toBe(true);
    expect(body.allow_squash_merge).toBe(true);
    expect(body.allow_merge_commit).toBe(false);
    expect(body.allow_rebase_merge).toBe(false);
    expect(body.allow_auto_merge).toBe(false);
    expect(body.allow_update_branch).toBe(false);
    expect(body.delete_branch_on_merge).toBe(false);
    expect(body.merge_commit_message).toBe("PR_TITLE");
    expect(body.squash_merge_commit_title).toBe("PR_TITLE");
    expect(body.squash_merge_commit_message).toBe("PR_BODY");

    const contents = await request("/api/v3/repos/acme/widgets/contents/README.md");
    expect(contents.status).toBe(200);
    const file = await json(contents);
    expect(file.type).toBe("file");
    expect(Uint8Array.fromBase64(file.content)).toEqual(new TextEncoder().encode("# widgets\n"));

    const tag = contents.headers.get("etag");
    expect(tag).toBeTruthy();
    const cached = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      headers: { "if-none-match": tag ?? "" },
    });
    expect(cached.status).toBe(304);
  });

  test("repository permissions separate an administrator from a writer", async () => {
    const { app, token } = await fixture();
    const tokenFor = (groups: string[], jti: string) =>
      mintToken(
        {
          sub: "user-1",
          login: "octocat",
          groups,
          exp: NOW + 3600,
          iat: NOW,
          jti,
        },
        "test-secret",
      );
    const permissionsFor = async (bearer?: string) => {
      const response = await app.request("/api/v3/repos/acme/widgets", {
        headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      });
      expect(response.status).toBe(200);
      return (await json(response)).permissions;
    };

    expect(await permissionsFor(tokenFor(["korrekt:acme:admin"], "j-admin"))).toEqual({
      admin: true,
      maintain: true,
      push: true,
      triage: true,
      pull: true,
    });

    // Write is not admin: reporting one as the other tells `gh` and editors that every
    // collaborator may change settings.
    const writer = await permissionsFor(token);
    expect(writer).toEqual({
      admin: false,
      maintain: false,
      push: true,
      triage: true,
      pull: true,
    });

    // A public repository is readable without a credential (D31), and nobody is an
    // administrator by arriving anonymously.
    const anonymous = await permissionsFor();
    expect(anonymous.admin).toBe(false);
    expect(anonymous.push).toBe(false);
    expect(anonymous.pull).toBe(true);
  });

  test("a pull request is created with its size, and a list computes no diff", async () => {
    const calls = { diffCommit: 0 };
    const { request, store } = await fixture({
      calls,
      refs: { "refs/heads/feature": FEATURE },
    });

    const created = await request("/api/v3/repos/acme/widgets/pulls", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Change", head: "feature", base: "main" }),
    });
    expect(created.status).toBe(201);
    const pull = await json<Record<string, number | null>>(created);
    // Measured once, before the record was written. The 201 itself costs no second diff.
    expect(pull.additions).toBe(1);
    expect(pull.deletions).toBe(0);
    expect(pull.changed_files).toBe(1);
    // Counted once, in the same measurement as the size: the head has one commit the base
    // lacks. A zero here was what `gh pr view --json commits` printed for every pull.
    expect(pull.commits).toBe(1);
    expect(calls.diffCommit).toBe(1);

    const stored = await store.repo("acme/widgets").pulls.get("1");
    expect(stored?.stats).toMatchObject({
      headSha: FEATURE,
      baseSha: COMMIT,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      commits: 1,
    });

    // The list reads the stored fact: every row already has its size, and no row pays for
    // a diff — which is the point of writing it at head-move time rather than on read.
    const listed = await json<Array<Record<string, number | null>>>(
      await request("/api/v3/repos/acme/widgets/pulls"),
    );
    expect(listed).toHaveLength(1);
    expect(listed[0]?.additions).toBe(1);
    expect(listed[0]?.deletions).toBe(0);
    expect(listed[0]?.changed_files).toBe(1);
    expect(listed[0]?.commits).toBe(1);
    expect(calls.diffCommit).toBe(1);

    const files = await json<Array<{ additions: number; deletions: number }>>(
      await request("/api/v3/repos/acme/widgets/pulls/1/files"),
    );
    expect(pull.additions).toBe(files.reduce((total, file) => total + file.additions, 0));
    expect(pull.deletions).toBe(files.reduce((total, file) => total + file.deletions, 0));
    expect(pull.changed_files).toBe(files.length);
  });
});
