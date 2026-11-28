import { Icon } from "../icons";
import { RelativeTime } from "./time";
import { VisibilityPill } from "./visibility";
import type { RepoSummary } from "./visibility";

/**
 * The repository rows. `/repositories` and `/stars` are two ways to arrive at the same
 * thing, so the row is drawn once: a star is a bookmark, not a second shape of repository.
 */
export function RepoList(props: { repos: RepoSummary[] }) {
  return (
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
  );
}
