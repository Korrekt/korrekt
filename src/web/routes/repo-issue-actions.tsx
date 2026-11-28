import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import type { WebContext } from "../runtime/types";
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
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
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
      priority?: string | null;
      status?: string | null;
      start_on?: string | null;
      due_on?: string | null;
      parent?: number | null;
      parent_ref?: string | null;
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
    // `12` at home, `owner/name#12` away, and an empty field clears the relation (0110).
    const parent = String(form.parent ?? "").trim();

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
        // The form carries the complete set, so an empty field clears the value (0094).
        priority: String(form.priority ?? "") || null,
        // An empty choice is `Untriaged`: 0114's absence of a status, never a stored word.
        status: String(form.status ?? "") || null,
        start_on: String(form.start_on ?? "") || null,
        due_on: String(form.due_on ?? "") || null,
        parent: parent === "" ? null : parent,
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
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/issues/:number/dependencies", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    // The field takes `12` or `owner/name#12` (0110); the API decides what either means.
    const response = await apiCall(c, `/repos/${key}/issues/${number}/dependencies/blocked_by`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: String(form.number ?? "").trim() }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That dependency was not added.", {
        title: "Issues",
        viewer: null,
      });
    }
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  web.post("/:owner/:repo/issues/:number/dependencies/:blocking/remove", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    const form = await c.req.parseBody();
    // A blocker in another repository is named by its own key, which the API reads from
    // the query because the path carries only the number (0110).
    const repo = c.req.query("repo");
    const scoped = repo ? `?repo=${encodeURIComponent(repo)}` : "";
    await apiCall(
      c,
      `/repos/${key}/issues/${number}/dependencies/blocked_by/${c.req.param("blocking")}${scoped}`,
      { method: "DELETE" },
    );
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });

  // The facts rail's three pickers (0094, 0093). Each one patches the record and comes back
  // to the pane it was opened from, the same shape the label and assignee pickers use.
  const factWrite = async (
    c: WebContext,
    number: string,
    body: Record<string, unknown>,
    refusal: string,
  ) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/issues/${number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? refusal, { title: "Issues", viewer: null });
    }
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  };

  web.post("/:owner/:repo/issues/:number/priority", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    return factWrite(
      c,
      c.req.param("number"),
      { priority: String(form.priority ?? "") || null },
      "That priority was not set.",
    );
  });

  // The board's one write (0114): a card moving between columns is its issue's status, and
  // `Untriaged` is the absence of one, so an empty field clears it rather than storing a word
  // the vocabulary does not have. `Done` never posts here — closing the issue moves a card.
  web.post("/:owner/:repo/issues/:number/status", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const status = String(form.status ?? "").trim();
    return factWrite(
      c,
      c.req.param("number"),
      { status: status === "" ? null : status },
      "That status was not set.",
    );
  });

  web.post("/:owner/:repo/issues/:number/dates", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    return factWrite(
      c,
      c.req.param("number"),
      {
        start_on: String(form.start_on ?? "") || null,
        due_on: String(form.due_on ?? "") || null,
      },
      "Those dates were not set.",
    );
  });

  web.post("/:owner/:repo/issues/:number/parent", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    // `12` at home, `owner/name#12` away, and an empty field removes the relation (0110).
    // The API parses and refuses either form, so the field itself checks nothing.
    const parent = String(form.number ?? "").trim();
    return factWrite(
      c,
      c.req.param("number"),
      { parent: parent === "" ? null : parent },
      "That parent was not set.",
    );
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
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });
}
