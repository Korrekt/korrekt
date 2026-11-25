import { Icon } from "../icons";
import { RelativeTime } from "./time";
import { VisibilityPill } from "./visibility";
import type { RepoSummary } from "./visibility";

export function HomePage(props: { repos: RepoSummary[]; viewer: string | null }) {
  return (
    <>
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <span>Repositories</span>
          </h1>
          <p class="lede row-gap">
            {props.viewer
              ? "Everything you can read, newest activity first."
              : "Public repositories. Sign in to see the ones your groups grant."}
          </p>
        </div>
        {props.viewer ? (
          <div class="cluster">
            <a class="btn btn--primary" href="/new">
              <Icon name="plus" size={17} />
              New repository
            </a>
          </div>
        ) : null}
      </div>

      {props.repos.length === 0 ? (
        <section class="card">
          <div class="card__body">
            <div class="empty">
              <p>
                {props.viewer
                  ? "No repositories yet. Create one, or push to an existing one."
                  : "Sign in to see your repositories."}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section class="card">
          <ul class="list list--repos">
            {props.repos.map((repo) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="repo" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${repo.full_name}`}>{repo.full_name}</a>{" "}
                    <VisibilityPill visibility={repo.visibility} private={repo.private} />
                    {/* One line, so the description gives way first; the title carries the
                        whole sentence once the row truncates it. */}
                    {repo.description ? (
                      <>
                        {" "}
                        <span class="list__desc" title={repo.description}>
                          {repo.description}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>
                <div class="list__end">
                  <RelativeTime value={repo.pushed_at ?? repo.updated_at} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
