import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { isVisibility } from "../../store/types";
import { Icon } from "../icons";
import { ConfirmPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerRepoSettingsWrite(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer } = rt;
  web.post("/:owner/:repo/settings", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        description: String(form.description ?? ""),
        // The API validates and normalises topics; an empty list clears them, which is
        // what an emptied field means.
        topics: String(form.topics ?? "")
          .split(",")
          .map((topic) => topic.trim())
          .filter(Boolean),
        homepage: String(form.homepage ?? "").trim(),
        // Only an answer the API knows is sent: a form that lost its radios must not
        // silently change the repository's reach.
        ...(isVisibility(form.visibility) ? { visibility: form.visibility } : {}),
        archived: form.archived === "1",
      }),
    });
    if (!response.ok) return c.text("Could not update the repository\n", response.status as never);
    return c.redirect(`/${key}/settings/general`, 303);
  });

  web.post("/:owner/:repo/settings/protection", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const branch = String(form.branch ?? "").trim();
    if (!branch) return c.text("A branch is required\n", 422);
    const response = await apiCall(
      c,
      `/repos/${key}/branches/${encodeURIComponent(branch)}/protection`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          required_pull_request_reviews: {
            required_approving_review_count: Number(form.required_approvals ?? "0") || 0,
            dismiss_stale_reviews: form.dismiss_stale === "1",
            approval_rules: [1, 2, 3]
              .map((row) => ({
                teams: [String(form[`approval_team_${row}`] ?? "")].filter(Boolean),
                min_approvals: Number(form[`approval_count_${row}`] ?? "0") || 0,
              }))
              .filter((rule) => rule.teams.length > 0 && rule.min_approvals > 0),
          },
          allow_force_pushes: { enabled: form.block_force !== "1" },
          allow_deletions: { enabled: form.block_delete !== "1" },
          allow_direct_push: form.allow_direct_push === "1",
          // 0102: "Require conversation resolution" is the pull's own flag, not a review
          // count; an unticked box says the branch does not ask for it.
          require_thread_resolution: form.require_thread_resolution === "1",
        }),
      },
    );
    if (!response.ok) return c.text("Could not save protection\n", response.status as never);
    return c.redirect(`/${key}/settings/branches`, 303);
  });

  web.get("/:owner/:repo/settings/protection/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const pattern = (c.req.query("pattern") ?? "").trim();
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo || !pattern) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Remove protection rule"
        description={`${key} · branch protection`}
        meta={pattern}
        consequence="The rule stops applying immediately. Branches it covered no longer require its approvals, and its restrictions on force-pushes and deletions no longer apply."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              The branches and their commits.
            </li>
            <li>
              <Icon name="check" size={18} />
              Reviews and approvals already recorded.
            </li>
          </ul>
        }
        action={`/${key}/settings/protection/delete`}
        fields={[
          ["pattern", pattern],
          ["confirm", "1"],
        ]}
        submit="Remove rule"
        cancelHref={`/${key}/settings/branches`}
        cancelLabel="Keep rule"
        note="Nothing changes until you click."
      />,
      { title: "Remove protection rule", viewer: { login } },
    );
  });

  web.post("/:owner/:repo/settings/protection/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const pattern = String(form.pattern ?? "");
    const branch = pattern.replace(/^refs\/heads\//, "");
    await apiCall(c, `/repos/${key}/branches/${encodeURIComponent(branch)}/protection`, {
      method: "DELETE",
    });
    return c.redirect(`/${key}/settings/branches`, 303);
  });

  web.post("/:owner/:repo/settings/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "").trim() !== key) {
      return c.text("Type the repository name exactly to delete it.\n", 422);
    }
    const response = await apiCall(c, `/repos/${key}`, { method: "DELETE" });
    if (!response.ok) {
      return c.newResponse("Could not delete the repository\n", response.status as never);
    }
    return c.redirect("/", 303);
  });
}
