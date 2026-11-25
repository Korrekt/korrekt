import { Icon } from "../icons";
import { Avatar } from "./labels";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { VisibilityPill } from "./visibility";
import type { RepoSummary } from "./visibility";

/** Creating a group is one form on its own page, reachable from the header menu. */
export function NewGroupPage(props: { canCreate: boolean; login: string | null }) {
  return (
    <>
      <PageHeader
        title="New group"
        description="A group owns repositories and teams. There are no sub-groups: one level, always."
      />
      {props.canCreate ? (
        <section class="card">
          <div class="card__body">
            <form method="post" action="/groups" class="form">
              <label class="field">
                <span class="field__label">Group key</span>
                <input
                  class="input input--narrow mono"
                  name="key"
                  required
                  placeholder="acme"
                  pattern="[a-z0-9][a-z0-9._\-]*"
                  aria-describedby="group-key-hint"
                />
                <span class="field__hint" id="group-key-hint">
                  One path segment, and it becomes the owner in every clone URL: lowercase letters,
                  digits, dots and dashes.
                </span>
              </label>
              <label class="field">
                <span class="field__label">Display name</span>
                <input class="input" name="name" placeholder="Acme" />
              </label>
              <label class="field">
                <span class="field__label">Description</span>
                <input class="input" name="description" placeholder="What this group works on" />
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Create group
                </button>
              </div>
            </form>
          </div>
        </section>
      ) : (
        <Empty>
          <p>Creating a group needs administrator access on this installation.</p>
          <p class="muted">
            {props.login
              ? "Ask an administrator to create it, or to give you the group's write claim."
              : "Sign in with an account that has it."}
          </p>
        </Empty>
      )}
    </>
  );
}

export interface GroupSummary {
  login: string;
  name: string;
  description: string;
  /** Content hash of the uploaded avatar; bumped, so a new image is a new URL. */
  avatar?: string;
}

export interface TeamSummary {
  slug: string;
  name: string;
  description: string;
  members: string[];
  maintainers: string[];
  /** Present on the API's team document; the team page passes grants separately. */
  repositories?: Array<{ repo: string; permission: string }>;
}

export function GroupsPage(props: { groups: GroupSummary[]; canCreate: boolean }) {
  return (
    <>
      <PageHeader
        title="Groups"
        description="A group owns repositories and teams. There are no sub-groups: one level, always."
        actions={
          props.canCreate ? (
            <a class="btn btn--primary" href="/groups/new">
              New group
            </a>
          ) : null
        }
      />
      {props.groups.length === 0 ? (
        <Empty>No groups yet. A group appears once it owns a repository.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.groups.map((group) => (
              <li class="list__row">
                <Avatar login={group.login} size={32} version={group.avatar} />
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/groups/${group.login}`}>{group.name || group.login}</a>
                  </div>
                  <div class="list__meta">
                    <span>@{group.login}</span>
                    {group.description ? <span>{group.description}</span> : null}
                  </div>
                </div>
                <div class="list__end">
                  <a class="btn btn--sm" href={`/groups/${group.login}/teams`}>
                    Teams
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function GroupPage(props: {
  group: GroupSummary;
  teams: TeamSummary[];
  repos: RepoSummary[];
  canAdmin: boolean;
  membershipSource?: "idp" | "korrekt";
  memberCount?: number;
}) {
  const base = `/groups/${props.group.login}`;
  return (
    <>
      <PageHeader
        title={props.group.name || props.group.login}
        description={`@${props.group.login}`}
        actions={
          props.canAdmin ? (
            <>
              <a class="btn" href={`${base}/issues`}>
                Issues
              </a>
              <a class="btn" href={`${base}/teams`}>
                Teams
              </a>
              <a class="btn" href={`${base}/projects`}>
                Projects
              </a>
              <a class="btn" href={`${base}/settings`}>
                Group settings
              </a>
            </>
          ) : (
            <>
              <a class="btn" href={`${base}/issues`}>
                Issues
              </a>
              <a class="btn" href={`${base}/teams`}>
                Teams
              </a>
              <a class="btn" href={`${base}/projects`}>
                Projects
              </a>
            </>
          )
        }
      />
      <div class="group-identity">
        <Avatar login={props.group.login} size={72} version={props.group.avatar} />
        <div>
          {props.group.description ? (
            <p class="page-description">{props.group.description}</p>
          ) : null}
          {props.membershipSource ? (
            <p class="muted group-membership">
              {props.membershipSource === "korrekt" ? (
                <>
                  Membership is managed in Korrekt
                  {props.memberCount !== undefined
                    ? ` — ${props.memberCount} ${props.memberCount === 1 ? "person" : "people"}`
                    : ""}
                  .
                </>
              ) : (
                <>Membership comes from the identity provider.</>
              )}
            </p>
          ) : null}
        </div>
      </div>

      <h2 class="section-heading">Teams</h2>
      {props.teams.length === 0 ? (
        <Empty>
          <p>This group has no teams yet.</p>
          <p class="muted">
            A team is a named set of people inside the group, and the thing a protection rule names
            when it counts approvals.{" "}
            {props.canAdmin ? (
              <a href={`${base}/teams`}>Create the first team</a>
            ) : (
              "Ask a group administrator to create one."
            )}
          </p>
        </Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.teams.map((team) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/teams/${team.slug}`}>{team.name}</a>
                  </div>
                  <div class="list__meta">
                    <span>
                      {team.members.length} {team.members.length === 1 ? "member" : "members"}
                    </span>
                    {team.description ? <span>{team.description}</span> : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 class="section-heading">Repositories</h2>
      {props.repos.length === 0 ? (
        <Empty>This group has no repositories yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.repos.map((repo) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="book" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${repo.full_name}`}>{repo.full_name}</a>
                  </div>
                  {repo.description ? <div class="list__meta">{repo.description}</div> : null}
                  {repo.topics && repo.topics.length > 0 ? (
                    <div class="list__meta">
                      {repo.topics.map((topic) => (
                        <a
                          class="tag tag--plain"
                          href={`/search?q=${encodeURIComponent(`topic:${topic}`)}&type=repositories`}
                        >
                          {topic}
                        </a>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div class="list__end">
                  <VisibilityPill visibility={repo.visibility} private={repo.private} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
