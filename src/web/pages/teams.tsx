import { Icon } from "../icons";
import { Avatar } from "./labels";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import type { GroupSummary, TeamSummary } from "./groups";

export function GroupTeamsPage(props: {
  group: GroupSummary;
  teams: TeamSummary[];
  canAdmin: boolean;
}) {
  const base = `/groups/${props.group.login}`;
  return (
    <>
      <PageHeader
        title={`${props.group.name || props.group.login} · Teams`}
        description="A team is a named set of people used to route and gate reviews."
        actions={
          <a class="btn" href={base}>
            Back to group
          </a>
        }
      />
      {props.canAdmin ? (
        <details class="panel">
          <summary class="btn">New team</summary>
          <form method="post" action={`${base}/teams`} class="form">
            <label class="field">
              <span class="field__label">Name</span>
              <input class="input" name="name" required placeholder="Security" />
            </label>
            <label class="field">
              <span class="field__label">Slug</span>
              <input
                class="input"
                name="slug"
                placeholder="security"
                pattern="[a-z0-9][a-z0-9\-]*"
              />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <input class="input" name="description" placeholder="Who this team is" />
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Create team
              </button>
            </div>
          </form>
        </details>
      ) : null}
      {props.teams.length === 0 ? (
        <Empty>No teams yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.teams.map((team) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="people" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/teams/${team.slug}`}>{team.name}</a>
                  </div>
                  <div class="list__meta">
                    <span>
                      @{props.group.login}/{team.slug}
                    </span>
                    {team.description ? <span>{team.description}</span> : null}
                  </div>
                  <div class="list__meta">
                    <span>
                      {team.members.length} {team.members.length === 1 ? "member" : "members"}
                    </span>
                    {team.maintainers.length > 0 ? (
                      <span>maintainers: {team.maintainers.join(", ")}</span>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function TeamPage(props: {
  group: GroupSummary;
  team: TeamSummary;
  canManage: boolean;
  /** Repositories this team has been given, and the ones it could be given. */
  repositories: Array<{ repo: string; permission: string }>;
  available: string[];
}) {
  const base = `/groups/${props.group.login}/teams/${props.team.slug}`;
  return (
    <>
      <PageHeader
        title={props.team.name}
        description={`@${props.group.login}/${props.team.slug}${props.team.description ? ` · ${props.team.description}` : ""}`}
        actions={
          <a class="btn" href={`/groups/${props.group.login}/teams`}>
            Back to teams
          </a>
        }
      />

      <h2 class="section-heading">Members</h2>
      {props.team.members.length === 0 ? (
        <Empty>No members yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.team.members.map((login) => (
              <li class="list__row">
                <Avatar login={login} />
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/users/${login}`}>{login}</a>
                  </div>
                </div>
                <div class="list__end">
                  {props.team.maintainers.includes(login) ? (
                    <span class="pill">maintainer</span>
                  ) : null}
                  {props.canManage ? (
                    <a class="btn btn--sm btn--quiet" href={`${base}/members/${login}/remove`}>
                      Remove {login}…
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 class="section-heading">Repositories</h2>
      {props.repositories.length === 0 ? (
        <Empty>
          <p>This team has no repositories yet.</p>
          <p class="muted">A grant adds access for every team member; it never takes any away.</p>
        </Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.repositories.map((grant) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${grant.repo}`}>{grant.repo}</a>
                  </div>
                  <div class="list__meta">
                    <span class="pill pill--plain">{grant.permission}</span>
                  </div>
                </div>
                {props.canManage ? (
                  <div class="list__end">
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`${base}/repositories/remove?repo=${encodeURIComponent(grant.repo)}`}
                    >
                      Remove access…
                    </a>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {props.canManage ? (
        <>
          <h2 class="section-heading">Give this team a repository</h2>
          {props.available.length === 0 ? (
            <p class="muted">Every repository this group owns is already granted.</p>
          ) : (
            <form method="post" action={`${base}/repositories`} class="inline-form">
              <label class="visually-hidden" for="team-repo">
                Repository
              </label>
              <select id="team-repo" name="repo" required>
                {props.available.map((repo) => (
                  <option value={repo}>{repo}</option>
                ))}
              </select>
              <label class="visually-hidden" for="team-permission">
                Access
              </label>
              <select id="team-permission" name="permission">
                <option value="read">read</option>
                <option value="write">write</option>
                <option value="admin">admin</option>
              </select>
              <input type="hidden" name="action" value="add" />
              <button class="btn btn--primary" type="submit">
                Grant access
              </button>
            </form>
          )}

          <h2 class="section-heading">Add a member</h2>
          <form method="post" action={`${base}/members`} class="stack narrow-form">
            <label>
              Handle
              <input name="login" required placeholder="octocat" />
            </label>
            <label class="check">
              <input type="checkbox" name="maintainer" value="1" /> Can manage this team
            </label>
            <input type="hidden" name="action" value="add" />
            <button class="btn btn--primary" type="submit">
              Add member
            </button>
          </form>

          <h2 class="section-heading">Team settings</h2>
          <form method="post" action={`${base}/settings`} class="stack narrow-form">
            <label>
              Name
              <input name="name" value={props.team.name} required />
            </label>
            <label>
              Description
              <input name="description" value={props.team.description} />
            </label>
            <button class="btn" type="submit">
              Save team
            </button>
          </form>
        </>
      ) : null}
    </>
  );
}
