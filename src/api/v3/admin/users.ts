import type { Hono } from "hono";

import { membershipSource } from "../../../policy/access";
import { apiUrl, iso, ownerOf, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { repoStores } from "./size";

export function registerAdminUsers(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * Everyone this deployment has ever seen, not only everyone with a profile record: a
   * login that exists solely as an issue author still owns content, and an admin asking
   * who is here should not have to cross-reference two pages.
   */
  api.get("/admin/users", async (c) => {
    const store = deps.store;
    const repos = await repoStores(deps);

    const seen = new Map<string, { name?: string; firstSeen: number }>();
    const note = (login: string | undefined, name?: string, at?: number): void => {
      if (!login) return;
      const current = seen.get(login);
      if (!current) {
        seen.set(login, {
          ...(name ? { name } : {}),
          firstSeen: at ?? Number.POSITIVE_INFINITY,
        });
        return;
      }
      if (!current.name && name) current.name = name;
      if (at !== undefined && at < current.firstSeen) current.firstSeen = at;
    };

    for (const record of await store.users.list()) note(record.login, record.displayName);
    for (const meta of await store.repositories.list()) {
      note(meta.createdBy.login, meta.createdBy.name, meta.createdAt);
    }
    for (const repo of repos) {
      for (const issue of await repo.issues.list()) {
        note(issue.author.login, issue.author.name, issue.createdAt);
      }
      for (const pull of await repo.pulls.list()) {
        note(pull.author.login, pull.author.name, pull.createdAt);
      }
    }
    for (const group of await store.groups.list()) {
      for (const login of group.members ?? []) note(login);
      for (const login of group.admins ?? []) note(login);
    }

    const sessions = new Map<string, number>();
    for (const session of await store.sessions.list()) {
      sessions.set(session.login, (sessions.get(session.login) ?? 0) + 1);
      note(session.login, undefined, session.createdAt);
    }

    const owned = new Map<string, number>();
    for (const meta of await store.repositories.list()) {
      const owner = ownerOf(meta.key);
      owned.set(owner, (owned.get(owner) ?? 0) + 1);
    }

    const groupsByLogin = new Map<string, string[]>();
    for (const group of await store.groups.list()) {
      for (const login of new Set([...(group.members ?? []), ...(group.admins ?? [])])) {
        groupsByLogin.set(login, [...(groupsByLogin.get(login) ?? []), group.key]);
      }
    }

    const teamsByLogin = new Map<string, string[]>();
    for (const team of await store.teams.list()) {
      for (const login of new Set([...team.members, ...team.maintainers])) {
        teamsByLogin.set(login, [...(teamsByLogin.get(login) ?? []), `${team.group}/${team.slug}`]);
      }
    }

    const users = (
      await Promise.all(
        [...seen.entries()].map(async ([login, evidence]) => {
          const profile = await store.users.get(login);
          const addresses = profile?.emails ?? [];
          const accountEmailIsListed =
            profile?.email !== undefined &&
            addresses.some((address) => address.address === profile.email);
          // The account-level address is the one the IdP asserted, which is why it counts
          // as an address even when nobody has verified it through the mail flow.
          const primary =
            addresses.find((address) => address.primary) ??
            (profile?.email && !accountEmailIsListed
              ? { address: profile.email, verified: false }
              : undefined);

          return {
            login,
            name: profile?.displayName || evidence.name || null,
            emails: addresses.length + (accountEmailIsListed || !profile?.email ? 0 : 1),
            primary_email: primary?.address ?? null,
            verified: primary?.verified ?? false,
            groups: (groupsByLogin.get(login) ?? []).sort(),
            teams: (teamsByLogin.get(login) ?? []).sort(),
            repositories: owned.get(login) ?? 0,
            sessions: sessions.get(login) ?? 0,
            // The store keeps no join date. The earliest thing it saw this login do is the
            // closest honest answer, and null when nothing about them carried a timestamp.
            created_at: Number.isFinite(evidence.firstSeen) ? iso(evidence.firstSeen) : null,
            url: apiUrl(deps, `/users/${login}`),
          };
        }),
      )
    ).sort((left, right) => left.login.localeCompare(right.login));

    return sendJson(c, { total_count: users.length, users });
  });

  api.get("/admin/groups", async (c) => {
    const teams = await deps.store.teams.list();
    const repositories = await deps.store.repositories.list();

    const groups = (await deps.store.groups.list())
      .map((group) => ({
        key: group.key,
        name: group.name,
        description: group.description,
        // The same helper the teams routes use (D36): a record written before the switch
        // existed reads as `idp`, so this panel cannot disagree with the access decisions.
        membership_source: membershipSource(group),
        members: group.members?.length ?? 0,
        admins: group.admins?.length ?? 0,
        teams: teams.filter((team) => team.group === group.key).length,
        repositories: repositories.filter((meta) => ownerOf(meta.key) === group.key).length,
        url: apiUrl(deps, `/orgs/${group.key}`),
      }))
      .sort((left, right) => left.key.localeCompare(right.key));

    return sendJson(c, { total_count: groups.length, groups });
  });
}
