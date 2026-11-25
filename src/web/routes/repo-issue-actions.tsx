import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { IssueEditPage } from "../pages";

export function registerRepoIssueActions(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, formList, fail, backTo, issueRepo, toggleReaction } = rt;
  web.post("/:owner/:repo/issues/:number/react", toggleReaction("issues"));
  web.post("/:owner/:repo/pull/:number/react", toggleReaction("pull"));

  web.post("/:owner/:repo/issues/:number/state", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: String(form.state ?? "open") }),
    });
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.get("/:owner/:repo/issues/:number/edit", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const repo = await issueRepo(c, key);
    const issue = await apiJson<{
      number: number;
      title: string;
      state: string;
      body: string;
      labels: Array<{ name: string; color: string }>;
      assignees: Array<{ login: string }>;
      comments: number;
      updated_at: string;
      milestone?: { number?: number; title: string } | null;
    }>(c, `/repos/${key}/issues/${number}`);
    if (!repo || !issue) return c.notFound();

    const milestones =
      (await apiJson<Array<{ number: number; title: string }>>(
        c,
        `/repos/${key}/milestones?state=open&per_page=100`,
      )) ?? [];
    // A closed milestone is not in the open list; keep it selectable so saving the form
    // does not silently unassign the issue.
    const current = issue.milestone;
    if (current?.number && !milestones.some((item) => item.number === current.number)) {
      milestones.push({ number: current.number, title: current.title });
    }

    return c.render(<IssueEditPage repo={repo} issue={issue} milestones={milestones} />, {
      title: `Edit #${issue.number}`,
      viewer: { login },
    });
  });

  web.post("/:owner/:repo/issues/:number/edit", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const split = (value: unknown) =>
      String(value ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    const milestone = Number(form.milestone);

    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        body: String(form.body ?? ""),
        labels: split(form.labels),
        assignees: split(form.assignees),
        milestone: Number.isInteger(milestone) && milestone > 0 ? milestone : null,
        state: form.state === "closed" ? "closed" : "open",
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update the issue\n", response.status as never);
    }
    return c.redirect(`/${key}/issues?selected=${number}`, 303);
  });

  web.post("/:owner/:repo/issues/:number/labels", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody({ all: true });
    // The picker submits the complete set, so an unchecked box removes the label.
    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: formList(form.labels) }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update labels\n", response.status as never);
    }
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/dependencies", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/issues/${number}/dependencies/blocked_by`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: Number(form.number) }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That dependency was not added.", {
        title: "Issues",
        viewer: null,
      });
    }
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/dependencies/:blocking/remove", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    await apiCall(
      c,
      `/repos/${key}/issues/${number}/dependencies/blocked_by/${c.req.param("blocking")}`,
      { method: "DELETE" },
    );
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });

  web.post("/:owner/:repo/issues/:number/assignees", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody({ all: true });
    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: formList(form.assignees) }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update assignees\n", response.status as never);
    }
    return c.redirect(backTo(c, `/${key}/issues?selected=${number}`, form.next), 303);
  });
}
