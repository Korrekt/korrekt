import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { NewPullPage, PullFilesPage } from "../pages";
import type { ReviewCommentJson } from "../console";
import { inlineThreads } from "../runtime/inline-threads";
import { pullRequestBody } from "../templates";
import type { RepoJson } from "../runtime/types";

export function registerRepoPullsNew(web: Hono, rt: WebRuntime): void {
  const { deps, apiCall, apiJson, viewer, fail, backTo } = rt;
  web.get("/:owner/:repo/pulls/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const branches = (await apiJson<Array<{ name: string }>>(c, `/repos/${key}/branches`)) ?? [];
    if (!repo) return c.notFound();
    const template = await pullRequestBody(deps.deps, key);
    return c.render(
      <NewPullPage repo={repo} branches={branches} {...(template ? { template } : {})} />,
      { title: "New pull request", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/pulls", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        body: String(form.body ?? ""),
        head: String(form.head ?? ""),
        base: String(form.base ?? ""),
      }),
    });

    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not create the pull request.", {
        title: "New pull request",
        viewer: null,
      });
    }

    const pull = (await response.json()) as { number: number };
    return c.redirect(`/${key}/pulls?selected=${pull.number}`, 303);
  });

  // One rendering per record: a pull is read and answered in the console's own pane, so
  // this route is a bookmark, a `gh`-printed URL and an old link all landing in one place.
  web.get("/:owner/:repo/pull/:number", (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    return c.redirect(`/${key}/pulls?selected=${encodeURIComponent(number)}`, 303);
  });

  /**
   * The page behind the pull request's "Changed files" link. `gh` reads the same
   * `/pulls/:number/files` resource; this renders the patches it returns.
   */
  web.get("/:owner/:repo/pull/:number/files", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const pull = await apiJson<{ number: number; title: string; state: string }>(
      c,
      `/repos/${key}/pulls/${number}`,
    );
    if (!repo || !pull) {
      return fail(c, 404, "Pull request not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // `undefined` is the API refusing the read (a head in another repository), which is not
    // an empty diff: the page has to say "cannot read" rather than "no changes".
    const answer = await apiJson<
      Array<{
        filename: string;
        status: string;
        additions: number;
        deletions: number;
        patch?: string;
      }>
    >(c, `/repos/${key}/pulls/${number}/files`);

    // The review threads cost one read here and are drawn under the lines they name (0100):
    // an anchor a reader cannot see is half a comment.
    const comments = await apiJson<ReviewCommentJson[]>(
      c,
      `/repos/${key}/pulls/${number}/comments`,
    );
    const canWrite = repo.permissions?.push === true;
    const next = rt.selfUrl(c);
    const threads = inlineThreads(comments ?? [], {
      base: `/${key}`,
      number: Number(number),
      next,
      canWrite,
    });

    return c.render(
      <PullFilesPage
        repo={repo}
        pull={pull}
        files={answer ?? []}
        refused={answer === undefined}
        threads={threads}
        {...(canWrite
          ? { newThread: { action: `/${key}/pull/${number}/comments/new`, next } }
          : {})}
      />,
      {
        title: `Files in #${number}`,
        viewer: login ? { login } : null,
      },
    );
  });

  web.post("/:owner/:repo/pull/:number/enqueue", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/enqueue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sha: String(form.sha ?? "") }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not queue the pull request.", {
        title: "Merge queue",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/pull/:number/dequeue", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/enqueue`, {
      method: "DELETE",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(
        c,
        response.status,
        error.message ?? "Could not remove the pull request from the queue.",
        {
          title: "Merge queue",
          viewer: null,
        },
      );
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  /**
   * A thread started from the diff (0100, 0101).
   *
   * The form names the file, the line and the side it was drawn under; the API stores the
   * anchor the reviewer supplied, exactly as the console's review form does.
   */
  web.post("/:owner/:repo/pull/:number/comments/new", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: String(form.path ?? ""),
        line: Number(form.line),
        side: form.side === "LEFT" ? "LEFT" : "RIGHT",
        body: String(form.body ?? ""),
      }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That comment was not posted.", {
        title: "Files in the pull request",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/pull/${number}/files`, form.return_to ?? form.next), 303);
  });
}
