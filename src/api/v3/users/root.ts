import type { Hono } from "hono";

import { apiUrl, sendJson, viewerJson, type ApiDeps, type ApiEnv } from "../helpers";

export function registerRootRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/", (c) =>
    sendJson(c, {
      current_user_url: apiUrl(deps, "/user"),
      current_user_authorizations_html_url: `${deps.publicUrl}/settings/connections/applications{/client_id}`,
      authorizations_url: apiUrl(deps, "/authorizations"),
      code_search_url: apiUrl(deps, "/search/code?q={query}{&page,per_page,sort,order}"),
      commit_search_url: apiUrl(deps, "/search/commits?q={query}{&page,per_page,sort,order}"),
      emails_url: apiUrl(deps, "/user/emails"),
      emojis_url: apiUrl(deps, "/emojis"),
      events_url: apiUrl(deps, "/events"),
      feeds_url: apiUrl(deps, "/feeds"),
      followers_url: apiUrl(deps, "/user/followers"),
      following_url: apiUrl(deps, "/user/following{/target}"),
      gists_url: apiUrl(deps, "/gists{/gist_id}"),
      hub_url: apiUrl(deps, "/hub"),
      issue_search_url: apiUrl(deps, "/search/issues?q={query}{&page,per_page,sort,order}"),
      issues_url: apiUrl(deps, "/issues"),
      keys_url: apiUrl(deps, "/user/keys{/key_id}"),
      label_search_url: apiUrl(
        deps,
        "/search/labels?q={query}&repository_id={repository_id}{&page,per_page}",
      ),
      notifications_url: apiUrl(deps, "/notifications"),
      organization_url: apiUrl(deps, "/orgs/{org}"),
      organization_repositories_url: apiUrl(deps, "/orgs/{org}/repos{?type,page,per_page,sort}"),
      organization_teams_url: apiUrl(deps, "/orgs/{org}/teams"),
      public_gists_url: apiUrl(deps, "/gists/public"),
      rate_limit_url: apiUrl(deps, "/rate_limit"),
      repository_url: apiUrl(deps, "/repos/{owner}/{repo}"),
      repository_search_url: apiUrl(
        deps,
        "/search/repositories?q={query}{&page,per_page,sort,order}",
      ),
      current_user_repositories_url: apiUrl(deps, "/user/repos{?type,page,per_page,sort}"),
      starred_url: apiUrl(deps, "/user/starred{/owner}{/repo}"),
      starred_gists_url: apiUrl(deps, "/gists/starred"),
      topic_search_url: apiUrl(deps, "/search/topics?q={query}{&page,per_page}"),
      user_url: apiUrl(deps, "/users/{user}"),
      user_organizations_url: apiUrl(deps, "/user/orgs"),
      user_repositories_url: apiUrl(deps, "/users/{user}/repos{?type,page,per_page,sort}"),
      user_search_url: apiUrl(deps, "/search/users?q={query}{&page,per_page,sort,order}"),
    }),
  );

  api.get("/user", async (c) => sendJson(c, await viewerJson(deps, c.get("claims"))));
}
