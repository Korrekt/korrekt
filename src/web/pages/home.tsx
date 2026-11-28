import { Icon } from "../icons";
import { RepoList } from "./repo-list";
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
          <RepoList repos={props.repos} />
        </section>
      )}
    </>
  );
}
