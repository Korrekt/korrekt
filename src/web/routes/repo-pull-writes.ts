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
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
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
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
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
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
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
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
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
    return c.redirect(backTo(c, `/${key}/pulls?selected=${number}`, form.next), 303);
  });
}
