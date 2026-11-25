import type { Stage21 } from "./chain";
import { DeleteRefPage, NewRefPage, refPath } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function refWritesRuntime(rt: Stage21) {
  const { apiCall, apiJson, viewer, fail, refSuffix, refSources, refNameProblem } = rt;
  const showNewRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: { login },
      });
    }
    const { sources } = await refSources(c, key);
    const source = c.req.query("source");
    return c.render(
      <NewRefPage repo={repo} kind={kind} sources={sources} {...(source ? { source } : {})} />,
      { title: `New ${kind}`, viewer: { login } },
    );
  };

  const createRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const area = kind === "branch" ? "branches" : "tags";
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: { login },
      });
    }

    const form = await c.req.parseBody();
    const name = String(form.name ?? "").trim();
    const source = String(form.source ?? "").trim();
    const { sources } = await refSources(c, key);

    const refuse = (error: string) => {
      // 422, not 500 and not a stack trace: the name was wrong, and the form says how.
      c.status(422);
      return c.render(
        <NewRefPage
          repo={repo}
          kind={kind}
          sources={sources}
          name={name}
          source={source}
          error={error}
        />,
        { title: `New ${kind}`, viewer: { login } },
      );
    };

    const problem = refNameProblem(kind, name);
    if (problem) return refuse(problem);

    const from = sources.find((candidate) => candidate.name === source);
    if (!from) {
      return refuse(`There is no branch or tag called "${source}" in this repository.`);
    }

    const refname = `refs/${kind === "branch" ? "heads" : "tags"}/${name}`;
    const response = await apiCall(c, `/repos/${key}/git/refs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: refname, sha: from.sha }),
    });
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, answer.message ?? `Could not create the ${kind}.`, {
        title: `New ${kind}`,
        viewer: { login },
      });
    }
    return c.redirect(`/${key}/${area}`, 303);
  };

  const showDeleteRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const area = kind === "branch" ? "branches" : "tags";
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: { login },
      });
    }

    const suffix = refSuffix(c, area);
    const name = suffix.endsWith("/delete") ? suffix.slice(0, -"/delete".length) : "";
    if (name === "") return c.notFound();

    const refs = await refSources(c, key);
    const row = (kind === "branch" ? refs.branches : refs.tags).find(
      (candidate) => candidate.name === name,
    );
    if (!row) {
      return fail(c, 404, `There is no ${kind} called "${name}".`, {
        title: "Not found",
        viewer: { login },
      });
    }

    return c.render(
      <DeleteRefPage
        repo={repo}
        kind={kind}
        ref={{
          name: row.name,
          sha: row.commit.sha,
          isDefault: kind === "branch" && row.name === repo.default_branch,
          protected: row.protected === true,
        }}
      />,
      { title: `Delete ${kind}`, viewer: { login } },
    );
  };

  const deleteRef = (kind: "branch" | "tag") => async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const area = kind === "branch" ? "branches" : "tags";

    const suffix = refSuffix(c, area);
    const name = suffix.endsWith("/delete") ? suffix.slice(0, -"/delete".length) : "";
    if (name === "") return c.notFound();

    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      // A delete that arrived without the confirmation is a mistake, not an outage:
      // nothing was attempted, and the status says the request was incomplete.
      return fail(c, 422, "Confirm the deletion first. Nothing was deleted.", {
        title: `Delete ${kind}`,
        viewer: { login },
      });
    }

    // `/git/refs/heads/x`: the API takes the name without the leading `refs/`, exactly as
    // GitHub spells the endpoint, and rebuilds it for Enroute.
    const response = await apiCall(
      c,
      `/repos/${key}/git/refs/${kind === "branch" ? "heads" : "tags"}/${refPath(name)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, answer.message ?? `Could not delete the ${kind}.`, {
        title: `Delete ${kind}`,
        viewer: { login },
      });
    }
    return c.redirect(`/${key}/${area}`, 303);
  };

  return { showNewRef, createRef, showDeleteRef, deleteRef };
}

export type RefWritesRuntime = ReturnType<typeof refWritesRuntime>;
