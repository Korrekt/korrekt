import { RepoList } from "./repo-list";
import type { RepoSummary } from "./visibility";

/**
 * `/stars` — the repositories this person starred.
 *
 * A star is a bookmark, so the page is the list `/repositories` already draws and nothing
 * else. Starring happens on the repository's own page; this is where the stars add up.
 */
export function StarsPage(props: { repos: RepoSummary[] }) {
  return (
    <>
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <span>Stars</span>
          </h1>
          <p class="lede row-gap">Repositories you have starred.</p>
        </div>
      </div>

      <section class="card">
        {props.repos.length === 0 ? (
          <div class="card__body">
            <div class="empty">
              <p>
                No starred repositories yet. Open a repository and press <b>Star</b> to keep it
                here.
              </p>
            </div>
          </div>
        ) : (
          <RepoList repos={props.repos} />
        )}
      </section>
    </>
  );
}
