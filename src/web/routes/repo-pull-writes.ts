import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";

export function registerRepoPullWrites(web: Hono, rt: WebRuntime): void {
  const { apiCall, viewer, fail, backTo } = rt;
  web.post("/:owner/:repo/pull/:number/merge", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/merge`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ merge_method: "squash" }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not merge.", {
        title: "Merge",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/pull/:number/reviewers", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const reviewers = String(form.reviewers ?? "")
      .split(",")
      .map((login) => login.trim())
      .filter(Boolean);
    const team = String(form.team_reviewer ?? "").trim();
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/requested_reviewers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reviewers, team_reviewers: team ? [team] : [] }),
    });
    if (!response.ok) {
      return c.newResponse("Could not request that review\n", response.status as never);
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/pull/:number/reviews", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const capacity = String(form.capacity ?? "").trim();
    await apiCall(c, `/repos/${key}/pulls/${number}/reviews`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: String(form.event ?? "COMMENT"),
        body: String(form.body ?? ""),
        // 0030: the capacity the reviewer chose. Absent means "the API's default", which
        // is the first unmet requirement they are eligible for.
        ...(capacity ? { capacity } : {}),
      }),
    });
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  /**
   * Lift a `changes_requested` hold (0076). The API requires a message; the field here is
   * required too, so the browser refuses before the round trip that would refuse anyway.
   */
  web.post("/:owner/:repo/pull/:number/reviews/:reviewId/dismiss", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(
      c,
      `/repos/${key}/pulls/${number}/reviews/${c.req.param("reviewId")}/dismissals`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: String(form.message ?? "") }),
      },
    );
    if (!response.ok) {
      return c.newResponse("Could not dismiss that review\n", response.status as never);
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/pull/:number/state", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(c, `/repos/${key}/pulls/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: String(form.state ?? "closed") }),
    });
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  /**
   * A thread's resolution and its replies (0100).
   *
   * The console addresses a comment by the API's numeric id, which is what the line
   * comments carry in the conversation it draws. Resolving writes the thread's root; the
   * reply joins the same thread whichever comment it was written under.
   */
  web.post("/:owner/:repo/pull/:number/comments/:comment/resolve", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/pulls/comments/${c.req.param("comment")}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolved: String(form.resolved ?? "") === "1" }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That thread was not changed.", {
        title: "Pull request",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${c.req.param("number")}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/pull/:number/comments/:comment/reply", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const thread = await apiCall(c, `/repos/${key}/pulls/comments/${c.req.param("comment")}`);
    if (!thread.ok)
      return fail(c, thread.status, "That thread could not be read.", {
        title: "Pull request",
        viewer: null,
      });
    const parent = (await thread.json()) as { path?: string; line?: number; side?: string };
    const response = await apiCall(c, `/repos/${key}/pulls/${number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        body: String(form.body ?? ""),
        path: parent.path ?? "",
        ...(parent.line !== undefined ? { line: parent.line } : {}),
        ...(parent.side ? { side: parent.side } : {}),
        in_reply_to: Number(c.req.param("comment")),
      }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That reply was not posted.", {
        title: "Pull request",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  /**
   * Apply a suggested change (0103): one commit on the pull's head branch, written through
   * the same contents path a browser edit uses. The console posts here so a refusal — a
   * protected branch, a file that moved — comes back as the page's own sentence.
   */
  web.post("/:owner/:repo/pull/:number/comments/:comment/apply-suggestion", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(
      c,
      `/repos/${key}/pulls/${number}/suggestions/${c.req.param("comment")}/apply`,
      { method: "POST" },
    );
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That suggestion was not applied.", {
        title: "Pull request",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/pulls?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });
}
