import { Icon } from "../icons";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { RelativeTime } from "./time";
import { VisibilityPill } from "./visibility";
import type { RepoSummary } from "./visibility";

/**
 * Explore: the public repositories this deployment holds, most recently pushed first.
 *
 * Without it `/explore` fell through to the profile route and rendered a person called
 * "explore", which is the failure mode of a catch-all address rather than a page.
 */
export function ExplorePage(props: {
  repos: Array<RepoSummary & { full_name: string; pushed_at?: string; updated_at?: string }>;
  viewer: string | null;
}) {
  return (
    <>
      <PageHeader
        title="Explore"
        description="Every public repository here, most recently pushed first."
      />
      {props.repos.length === 0 ? (
        <Empty>No public repositories yet.</Empty>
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
                  <div class="list__meta">
                    Updated <RelativeTime value={repo.pushed_at ?? repo.updated_at ?? ""} />
                  </div>
                </div>
                <div class="list__end">
                  <VisibilityPill visibility={repo.visibility} private={repo.private} />
                  {repo.archived ? <span class="pill pill--plain">Archived</span> : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
