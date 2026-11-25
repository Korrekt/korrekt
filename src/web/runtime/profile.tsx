import type { Stage9 } from "./chain";
import { ANONYMOUS_CLAIMS } from "../../auth/authenticate";
import { canRead as canReadAccess } from "../../policy/access";
import { ProfilePage } from "../pages";
import type { ProfileWork } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function profileRuntime(rt: Stage9) {
  const { deps, apiCall, apiJson, viewer, sessionClaims, accessOf } = rt;
  const profilePage = async (c: WebContext, target: string) => {
    const viewerLogin = await viewer(c);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    const user = await apiJson<{
      login: string;
      name?: string;
      bio?: string;
      location?: string;
      blog?: string;
      pronouns?: string;
    }>(c, `/users/${target}`);
    if (!user) return c.notFound();
    const repos = (await apiJson<RepoJson[]>(c, `/users/${target}/repos?per_page=100`)) ?? [];

    // Counts and the open work come from the projection: a profile is a view of records
    // Korrekt already owns, not a second index to keep in sync. The walk is the same one
    // the counts already cost, so the cards are free.
    let repositories = 0;
    const openIssues: ProfileWork[] = [];
    const openPulls: ProfileWork[] = [];
    for (const key of deps.deps.registry.keys()) {
      const meta = await deps.deps.store.repositories.get(key);
      if (!meta || !canReadAccess(await accessOf(claims), key, meta)) continue;
      if (key.split("/")[0] === target) repositories += 1;
      const bucket = deps.deps.store.repo(key);
      for (const issue of await bucket.issues.list()) {
        if (issue.author.login !== target || issue.state !== "open") continue;
        openIssues.push({
          repo: key,
          number: issue.number,
          title: issue.title,
          updatedAt: issue.updatedAt,
        });
      }
      for (const pull of await bucket.pulls.list()) {
        if (pull.author.login !== target || pull.state !== "open") continue;
        openPulls.push({
          repo: key,
          number: pull.number,
          title: pull.title,
          updatedAt: pull.updatedAt,
        });
      }
    }
    const newestFirst = (rows: ProfileWork[]) =>
      rows.sort((left, right) => right.updatedAt - left.updatedAt);

    const social = await apiJson<{ followers?: number; following?: number }>(c, `/users/${target}`);
    const follows =
      viewerLogin && viewerLogin !== target
        ? await apiCall(c, `/user/following/${encodeURIComponent(target)}`)
        : undefined;
    const blocked =
      viewerLogin && viewerLogin !== target
        ? (await apiCall(c, `/user/blocks/${encodeURIComponent(target)}`)).status === 204
        : false;
    const profileReadme = await apiJson<{ content?: string; encoding?: string }>(
      c,
      `/repos/${target}/${target}/contents/README.md`,
    );
    const readme =
      profileReadme?.content && profileReadme.encoding === "base64"
        ? new TextDecoder().decode(Uint8Array.fromBase64(profileReadme.content.replace(/\n/g, "")))
        : null;

    return c.render(
      <ProfilePage
        user={user}
        repos={repos}
        viewer={viewerLogin}
        stats={{
          repositories,
          openIssues: openIssues.length,
          openPulls: openPulls.length,
          followers: social?.followers ?? 0,
          following: social?.following ?? 0,
        }}
        following={follows?.status === 204}
        blocked={blocked}
        readme={readme}
        openIssues={newestFirst(openIssues)}
        openPulls={newestFirst(openPulls)}
      />,
      { title: user.name || target, viewer: viewerLogin ? { login: viewerLogin } : null },
    );
  };

  return { profilePage };
}

export type ProfileRuntime = ReturnType<typeof profileRuntime>;
