import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage, GroupTeamsPage, TeamPage } from "../pages";
import type { TeamSummary } from "../pages";
import type { RepoJson, TeamJson } from "../runtime/types";

export function registerGroupsTeams(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, accessOf, isGroupAdminClaims, groupClaims, loadGroup } = rt;
  web.get("/groups/:group/teams", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    const teams = (await apiJson<TeamJson[]>(c, `/orgs/${group}/teams`)) ?? [];
    return c.render(
      <GroupTeamsPage
        group={org}
        teams={teams}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
      />,
      { title: `${org.name || group} teams`, viewer: login ? { login } : null },
    );
  });

  web.post("/groups/:group/teams", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}/teams`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        slug: String(form.slug ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the team\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/teams`, 303);
  });

  web.get("/groups/:group/teams/:team", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const org = await loadGroup(c, group);
    const team = await apiJson<TeamJson>(c, `/orgs/${group}/teams/${slug}`);
    if (!org || !team) return c.notFound();
    const canManage =
      isGroupAdminClaims(await accessOf(claims), group) || team.maintainers.includes(login ?? "");
    const groupRepos =
      (await apiJson<RepoJson[]>(c, `/users/${group}/repos?per_page=100`))?.map(
        (repo) => repo.full_name,
      ) ?? [];
    const granted = team.repositories ?? [];

    return c.render(
      <TeamPage
        group={org}
        team={team}
        canManage={canManage}
        repositories={granted}
        available={groupRepos.filter((repo) => !granted.some((grant) => grant.repo === repo))}
      />,
      { title: team.name, viewer: login ? { login } : null },
    );
  });

  web.get("/groups/:group/teams/:team/members/:login/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const handle = c.req.param("login") ?? "";
    const org = await loadGroup(c, group);
    const team = await apiJson<TeamSummary>(c, `/orgs/${group}/teams/${slug}`);
    if (!org || !team || !team.members.includes(handle)) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${handle}`}
        description={`@${group}/${slug}`}
        meta={team.maintainers.includes(handle) ? "Team maintainer" : "Team member"}
        consequence={`${handle} loses access through this team immediately. Their account and membership of other teams are unchanged.`}
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Their open pull requests and comments.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every commit they have already pushed.
            </li>
          </ul>
        }
        action={`/groups/${group}/teams/${slug}/members`}
        fields={[
          ["login", handle],
          ["action", "remove"],
          ["confirm", "1"],
        ]}
        submit={`Remove ${handle}`}
        cancelHref={`/groups/${group}/teams/${slug}`}
        cancelLabel={`Keep ${handle}`}
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${handle}`, viewer: { login } },
    );
  });

  web.get("/groups/:group/teams/:team/repositories/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const repo = (c.req.query("repo") ?? "").trim();
    const org = await loadGroup(c, group);
    const team = await apiJson<TeamSummary>(c, `/orgs/${group}/teams/${slug}`);
    const grant = team?.repositories?.find((entry) => entry.repo === repo);
    if (!org || !team || !grant) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${repo} access`}
        description={`@${group}/${slug}`}
        meta={`${grant.permission} permission`}
        consequence={`Every member of ${team.name} loses their access through this team. Access granted by another team or directly is unchanged.`}
        action={`/groups/${group}/teams/${slug}/repositories`}
        fields={[
          ["repo", repo],
          ["action", "remove"],
          ["confirm", "1"],
        ]}
        submit="Remove access"
        cancelHref={`/groups/${group}/teams/${slug}`}
        cancelLabel="Keep access"
        note="The repository and its history are untouched."
      />,
      { title: `Remove ${repo} access`, viewer: { login } },
    );
  });
}
