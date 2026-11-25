import { Icon } from "../icons";
import type { IconName } from "../icons";
import { Avatar } from "./labels";
import { Empty, Markdown } from "./markdown";
import { RelativeTime } from "./time";
import { VisibilityPill } from "./visibility";
import type { RepoSummary } from "./visibility";

export interface ProfileUser {
  login: string;
  name?: string;
  bio?: string;
  location?: string;
  blog?: string;
  pronouns?: string;
}

/**
 * The person's open work, as the mock's middle column draws it: a card of rows, each one
 * linking to the record where it lives. Nothing is repeated from the facts rail except
 * the count, which is the card's own.
 */
function workCard(title: string, glyph: IconName, rows: ProfileWork[]) {
  if (rows.length === 0) return null;
  const shown = rows.slice(0, 10);
  return (
    <section class="card">
      <div class="card__head">
        <h2 class="card__title">
          {title} <span class="pill">{rows.length}</span>
        </h2>
        {rows.length > shown.length ? (
          <div class="cluster">
            <span class="muted small">Newest {shown.length}</span>
          </div>
        ) : null}
      </div>
      <ul class="list">
        {shown.map((row) => (
          <li class="list__row">
            <span class={`state state--open state__icon`} aria-hidden="true">
              <Icon name={glyph} size={26} />
            </span>
            <div class="list__main">
              <div class="list__title">
                <a
                  href={`/${row.repo}/${glyph === "pull" ? "pulls" : "issues"}?selected=${row.number}`}
                >
                  {row.title}
                </a>
              </div>
              <div class="list__meta">
                <span class="mono">{row.repo}</span> · #{row.number} · updated{" "}
                {/* The store keeps epoch seconds; `RelativeTime` reads a date. Without
                    the conversion every card said "updated 1970-01-21". */}
                <RelativeTime value={row.updatedAt * 1000} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One record in a profile's work column: where it lives, not a second copy of it. */
export interface ProfileWork {
  repo: string;
  number: number;
  title: string;
  updatedAt: number;
}

export function ProfilePage(props: {
  user: ProfileUser;
  repos: RepoSummary[];
  viewer: string | null;
  stats: {
    repositories: number;
    openIssues: number;
    openPulls: number;
    followers?: number;
    following?: number;
  };
  /** Whether the viewer follows this person, and whether following is possible at all. */
  following?: boolean;
  /** Whether the viewer blocked this person (0087), which also hides the follow button. */
  blocked?: boolean;
  readme?: string | null;
  /** The person's open work, newest first. The cards are drawn only when there is work. */
  openPulls?: ProfileWork[];
  openIssues?: ProfileWork[];
}) {
  const isSelf = props.viewer === props.user.login;
  const name = props.user.name || props.user.login;

  return (
    <div class="profile">
      {/* Who this is stays in a column of its own, so what they have done keeps two
          thirds of the width and the identity stays in view while it is read. */}
      <aside class="profile__who">
        <Avatar login={props.user.login} size={220} />
        <div class="profile__names">
          <h1 class="profile__name">{name}</h1>
          <p class="profile__handle">
            @{props.user.login}
            {props.user.pronouns ? ` · ${props.user.pronouns}` : ""}
          </p>
        </div>
        {props.user.bio ? <p class="profile__bio">{props.user.bio}</p> : null}

        {isSelf || props.viewer ? (
          <div class="cluster row-gap">
            {isSelf ? (
              <a class="btn btn--sm" href="/settings/profile">
                Edit profile
              </a>
            ) : (
              <>
                {/* 0087: a blocked person has no follow button, because the follow would be
                    refused — a button that can only fail is furniture. */}
                {props.blocked ? null : (
                  <form method="post" action={`/users/${props.user.login}/follow`}>
                    <input
                      type="hidden"
                      name="action"
                      value={props.following ? "unfollow" : "follow"}
                    />
                    <button class="btn btn--sm" type="submit">
                      {props.following ? "Unfollow" : "Follow"}
                    </button>
                  </form>
                )}
                <form method="post" action={`/users/${props.user.login}/block`}>
                  <input type="hidden" name="action" value={props.blocked ? "unblock" : "block"} />
                  <button class="btn btn--sm btn--quiet" type="submit">
                    {props.blocked ? "Unblock" : "Block"}
                  </button>
                </form>
              </>
            )}
          </div>
        ) : null}

        <ul class="profile__facts">
          {props.user.location ? (
            <li>
              <Icon name="home" size={18} />
              <span>{props.user.location}</span>
            </li>
          ) : null}
          {props.user.blog ? (
            <li>
              <Icon name="external" size={18} />
              <a href={props.user.blog} rel="nofollow me noopener">
                {props.user.blog.replace(/^https?:\/\//, "")}
              </a>
            </li>
          ) : null}
          <li>
            <Icon name="book" size={18} />
            <span>
              {props.stats.repositories}{" "}
              {props.stats.repositories === 1 ? "repository" : "repositories"}
            </span>
          </li>
          <li>
            <Icon name="issue" size={18} />
            <span>
              {props.stats.openIssues} open {props.stats.openIssues === 1 ? "issue" : "issues"}
            </span>
          </li>
          <li>
            <Icon name="pull" size={18} />
            <span>
              {props.stats.openPulls} open{" "}
              {props.stats.openPulls === 1 ? "pull request" : "pull requests"}
            </span>
          </li>
          <li>
            <Icon name="people" size={18} />
            <span>
              <strong>{props.stats.followers ?? 0}</strong>{" "}
              {(props.stats.followers ?? 0) === 1 ? "follower" : "followers"} ·{" "}
              <strong>{props.stats.following ?? 0}</strong> following
            </span>
          </li>
        </ul>
      </aside>

      <div class="profile__main">
        {workCard("Open pull requests", "pull", props.openPulls ?? [])}
        {workCard("Open issues", "issue", props.openIssues ?? [])}

        {props.readme ? (
          <section class="card">
            <div class="card__head">
              <span class="card__title">
                {props.user.login}/{props.user.login} · README.md
              </span>
            </div>
            <div class="card__body">
              <div class="prose">
                <Markdown source={props.readme} />
              </div>
            </div>
          </section>
        ) : null}

        <section class="card">
          <div class="card__head">
            <h2 class="card__title">Repositories</h2>
            <div class="cluster">
              <span class="pill pill--plain">{props.stats.repositories}</span>
            </div>
          </div>
          {props.repos.length === 0 ? (
            <div class="card__body">
              <Empty>No repositories yet.</Empty>
            </div>
          ) : (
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
                    <span class="muted small">
                      Updated <RelativeTime value={repo.pushed_at ?? repo.updated_at} />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
