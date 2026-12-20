import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { MilestonesPage, NewIssuePage } from "../pages";
import { issueTemplates } from "../templates";
import type { MilestoneJson } from "../runtime/types";

export function registerRepoIssuesNew(web: Hono, rt: WebRuntime): void {
  const { deps, apiCall, apiJson, viewer, backTo, fail, issueRepo } = rt;
  web.get("/:owner/:repo/issues/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const milestones =
      (await apiJson<Array<{ number: number; title: string }>>(
        c,
        `/repos/${key}/milestones?state=open&per_page=100`,
      )) ?? [];
    // Templates are the repository's own files on its default branch (0083); a reading
    // failure is "no templates", because a form that will not open is worse than an
    // empty one.
    const templates = await issueTemplates(deps.deps, key);
    const wanted = c.req.query("template");
    const chosen =
      wanted !== undefined ? templates.find((template) => template.file === wanted) : undefined;
    return c.render(
      <NewIssuePage
        repo={repo}
        milestones={milestones}
        {...(templates.length > 0 ? { templates } : {})}
        {...(chosen ? { chosen } : {})}
      />,
      { title: "New issue", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/issues", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const labels = String(form.labels ?? "")
      .split(",")
      .map((label) => label.trim())
      .filter(Boolean);
    const assignees = String(form.assignees ?? "")
      .split(",")
      .map((assignee) => assignee.trim())
      .filter(Boolean);

    const response = await apiCall(c, `/repos/${key}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        body: String(form.body ?? ""),
        labels,
        assignees,
        ...(Number(form.milestone) ? { milestone: Number(form.milestone) } : {}),
        // Korrekt's own fields (0094, 0093); an empty form field is "not set", which the
        // API reads as absence rather than as a stored word.
        ...(String(form.priority ?? "") ? { priority: String(form.priority) } : {}),
        ...(String(form.status ?? "") ? { status: String(form.status) } : {}),
        ...(String(form.start_on ?? "") ? { start_on: String(form.start_on) } : {}),
        ...(String(form.due_on ?? "") ? { due_on: String(form.due_on) } : {}),
        // `12` at home or `owner/name#12` away; the API parses and refuses both (0110).
        ...(String(form.parent ?? "").trim() ? { parent: String(form.parent).trim() } : {}),
      }),
    });

    if (!response.ok)
      return c.newResponse("Could not create the issue\n", response.status as never);
    const issue = (await response.json()) as { number: number };
    return c.redirect(`/${key}/issues?selected=${issue.number}`, 303);
  });

  web.get("/:owner/:repo/milestones", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const milestones =
      (await apiJson<MilestoneJson[]>(c, `/repos/${key}/milestones?state=${state}&per_page=100`)) ??
      [];
    return c.render(
      <MilestonesPage
        repo={repo}
        milestones={milestones}
        state={state}
        canWrite={repo.permissions?.push === true}
      />,
      { title: "Milestones", viewer: login ? { login } : null },
    );
  });

  web.post("/:owner/:repo/milestones", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/milestones`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: String(form.title ?? ""),
        description: String(form.description ?? ""),
        due_on: String(form.due_on ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the milestone\n", response.status as never);
    }
    return c.redirect(`/${key}/milestones`, 303);
  });

  for (const [action, state] of [
    ["close", "closed"],
    ["reopen", "open"],
  ] as const) {
    web.post(`/:owner/:repo/milestones/:number/${action}`, async (c) => {
      if (!(await viewer(c))) return c.redirect("/login", 303);
      const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
      const number = c.req.param("number");
      const response = await apiCall(c, `/repos/${key}/milestones/${number}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state }),
      });
      if (!response.ok) {
        return c.newResponse("Could not update the milestone\n", response.status as never);
      }
      return c.redirect(`/${key}/milestones`, 303);
    });
  }

  // One rendering per record: the issue is read and answered in the console's own pane.
  // An old link, a `gh`-printed URL or a bookmark lands on the list with that record
  // selected, so nothing has to know two shapes of the same issue.
  web.get("/:owner/:repo/issues/:number", (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    return c.redirect(`/${key}/issues?selected=${encodeURIComponent(number)}`, 303);
  });

  web.post("/:owner/:repo/issues/:number/comments", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const number = c.req.param("number");
    // Multipart, because the reply can carry files (0099). `parseBody` reads both shapes,
    // so the same form still works with the file input left empty. `all` is what keeps
    // every chosen file: the input is `multiple`, and without it the parser keeps only
    // the last one.
    const form = await c.req.parseBody({ all: true });
    const response = await apiCall(c, `/repos/${key}/issues/${number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: String(form.body ?? "") }),
    });
    // A refused comment is the reader's own text: say why, do not redirect as if it had
    // been posted.
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "The comment was not posted.", {
        title: "Issues",
        viewer: { login: (await viewer(c)) ?? "" },
      });
    }

    // The comment exists now, so its files can name it. An upload that fails leaves the
    // words posted and says which file is missing, rather than losing both.
    const created = (await response.json()) as { id: number };
    const chosen = Array.isArray(form.file) ? form.file : [form.file];
    for (const file of chosen) {
      if (!(file instanceof File) || file.size === 0) continue;
      const uploaded = await apiCall(
        c,
        `/repos/${key}/issues/comments/${created.id}/attachments?name=${encodeURIComponent(file.name)}`,
        {
          method: "POST",
          headers: { "content-type": file.type || "application/octet-stream" },
          body: file,
        },
      );
      if (uploaded.ok) continue;
      const error = (await uploaded.json().catch(() => ({}))) as { message?: string };
      return fail(
        c,
        uploaded.status,
        `The comment was posted, but ${file.name} was not attached: ${
          error.message ?? "the upload failed"
        }`,
        { title: "Issues", viewer: { login: (await viewer(c)) ?? "" } },
      );
    }
    return c.redirect(
      backTo(c, `/${key}/issues?selected=${number}`, form.return_to ?? form.next),
      303,
    );
  });
}
