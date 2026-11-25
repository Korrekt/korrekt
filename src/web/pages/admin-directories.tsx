import { grouped, plural, someNames, stampValue } from "./admin-helpers";
import type { AdminGroups, AdminRepository, AdminRevocation, AdminUsers } from "./admin-types";
import { SettingsCard } from "./page-layout";
import { RelativeTime } from "./time";
import { VisibilityPill } from "./visibility";
import type { Visibility } from "../../store/types";

/** The operator console's directories: users, groups, repositories and revocations. */
export function AdminDirectories(props: {
  users?: AdminUsers;
  groups?: AdminGroups;
  repositories?: AdminRepository[];
  revocations?: AdminRevocation[];
}) {
  const unavailable = (what: string) => (
    <p class="notice notice--warn">
      Unavailable — the admin API did not answer for {what}. Every other panel still shows what it
      could read.
    </p>
  );

  return (
    <>
      <SettingsCard title="Users">
        {props.users === undefined ? (
          unavailable("the user list")
        ) : props.users.users.length === 0 ? (
          <p class="muted">
            Nobody recorded yet. A login appears here as soon as it owns something — a repository,
            an issue, a session.
          </p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                {plural(props.users.total_count, "user", "users")}, with the groups and teams that
                grant them access
              </caption>
              <thead>
                <tr>
                  <th scope="col" class="col-actor">
                    Login
                  </th>
                  <th scope="col">Name</th>
                  <th scope="col" class="col-address">
                    Email
                  </th>
                  <th scope="col" class="drop-md">
                    Groups
                  </th>
                  <th scope="col" class="drop-md">
                    Teams
                  </th>
                  <th scope="col" class="col-number">
                    Repositories
                  </th>
                  <th scope="col" class="drop-sm col-number">
                    Sessions
                  </th>
                </tr>
              </thead>
              <tbody>
                {props.users.users.map((user) => (
                  <tr>
                    <td class="col-actor">
                      <a href={`/users/${encodeURIComponent(user.login)}`}>{user.login}</a>
                    </td>
                    <td>{user.name ?? "—"}</td>
                    <td class="col-address">
                      {user.primary_email ?? <span class="muted">no address</span>}
                      {user.primary_email ? (
                        <>
                          {" "}
                          <span class={`pill ${user.verified ? "pill--open" : "pill--warn"}`}>
                            {user.verified ? "verified" : "not verified"}
                          </span>
                          {user.emails > 1 ? (
                            <span class="muted"> · {grouped(user.emails)} addresses</span>
                          ) : null}
                        </>
                      ) : null}
                    </td>
                    <td class="drop-md">{someNames(user.groups)}</td>
                    <td class="drop-md">{someNames(user.teams)}</td>
                    <td class="col-number">{grouped(user.repositories)}</td>
                    <td class="drop-sm col-number">{grouped(user.sessions)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Groups">
        {props.groups === undefined ? (
          unavailable("the group list")
        ) : props.groups.groups.length === 0 ? (
          <p class="muted">No group has been created yet.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                Groups, where their membership comes from, and what each one holds
              </caption>
              <thead>
                <tr>
                  <th scope="col">Key</th>
                  <th scope="col">Name</th>
                  <th scope="col" class="drop-md">
                    Membership
                  </th>
                  <th scope="col" class="col-number">
                    Members
                  </th>
                  <th scope="col" class="col-number">
                    Admins
                  </th>
                  <th scope="col" class="drop-sm col-number">
                    Teams
                  </th>
                  <th scope="col" class="drop-sm col-number">
                    Repositories
                  </th>
                </tr>
              </thead>
              <tbody>
                {props.groups.groups.map((group) => (
                  <tr>
                    <td>
                      <a href={`/groups/${encodeURIComponent(group.key)}`}>{group.key}</a>
                    </td>
                    <td>{group.name}</td>
                    <td class="drop-md">
                      <span class="pill">{group.membership_source}</span>
                    </td>
                    <td class="col-number">{grouped(group.members)}</td>
                    <td class="col-number">{grouped(group.admins)}</td>
                    <td class="drop-sm col-number">{grouped(group.teams)}</td>
                    <td class="drop-sm col-number">{grouped(group.repositories)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Repositories">
        {props.repositories === undefined ? (
          unavailable("the repository list")
        ) : props.repositories.length === 0 ? (
          <p class="muted">No repository exists yet.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                Repositories, their visibility, and whether Git and the store both hold them
              </caption>
              <thead>
                <tr>
                  <th scope="col" class="col-repo">
                    Repository
                  </th>
                  <th scope="col">Visibility</th>
                  <th scope="col">In Git</th>
                  <th scope="col" class="drop-md col-actor">
                    Created by
                  </th>
                  <th scope="col" class="drop-md col-when">
                    Updated
                  </th>
                </tr>
              </thead>
              <tbody>
                {props.repositories.map((repository) => (
                  <tr>
                    <td class="col-repo">
                      {/* The description is the tooltip, not a second line: a row that
                        grows for it makes every row a different height. */}
                      <a href={`/${repository.key}`} title={repository.description}>
                        {repository.key}
                      </a>
                    </td>
                    <td>
                      <VisibilityPill
                        visibility={repository.visibility}
                        private={repository.private}
                      />{" "}
                      {repository.archived ? <span class="pill pill--draft">Archived</span> : null}
                    </td>
                    <td>
                      {repository.git_present ? (
                        <span class="muted">present</span>
                      ) : (
                        // A repository the registry does not list answers every push with a
                        // refusal, so the row has to say so rather than show a dash.
                        <span class="console-alert">missing from Git</span>
                      )}
                      {repository.store_present ? null : (
                        <span class="console-alert">no store record</span>
                      )}
                    </td>
                    <td class="drop-md col-actor">
                      <a href={`/users/${encodeURIComponent(repository.created_by)}`}>
                        {repository.created_by}
                      </a>
                    </td>
                    <td class="drop-md col-when">
                      <RelativeTime value={stampValue(repository.updated_at)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Revoked tokens">
        <p class="muted">
          A revoked token is refused even if it has not expired. Un-revoking puts it back in use
          until its own expiry.
        </p>
        {props.revocations === undefined ? (
          unavailable("the revocation list")
        ) : props.revocations.length === 0 ? (
          <p class="muted">No token is revoked.</p>
        ) : (
          <ul class="list">
            {props.revocations.map((revocation) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <code>{revocation.jti}</code>
                  </div>
                  <div class="list__meta">
                    <span>{revocation.sub || "unknown subject"}</span>
                    <span>
                      revoked <RelativeTime value={stampValue(revocation.revoked_at)} />
                    </span>
                    <span>
                      expires <RelativeTime value={stampValue(revocation.exp)} />
                    </span>
                    {revocation.reason ? <span>{revocation.reason}</span> : null}
                  </div>
                </div>
                <div class="list__end">
                  <a
                    class="btn btn--sm btn--quiet"
                    href={`/admin/revocations/delete?jti=${encodeURIComponent(revocation.jti)}`}
                  >
                    Un-revoke…
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}

        <h3>Revoke a token</h3>
        <form method="post" action="/admin/revocations" class="stack">
          <label>
            jti
            <input name="jti" required placeholder="token identifier" />
          </label>
          <label>
            Subject
            <input name="sub" placeholder="user-1" />
          </label>
          <label>
            Reason
            <input name="reason" placeholder="incident" />
          </label>
          <label class="check-row">
            <input type="checkbox" name="confirm" value="1" required />
            <span>I understand this token stops working immediately.</span>
          </label>
          <button class="btn btn--danger" type="submit">
            Revoke token
          </button>
        </form>
      </SettingsCard>
    </>
  );
}
