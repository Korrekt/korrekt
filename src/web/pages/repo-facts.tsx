import { Avatar } from "./labels";
import { RelativeTime } from "./time";
import type { RepoSummary } from "./visibility";

/** The right-hand facts rail of a repository page: about, release, contributors. */
export function RepoFacts(props: {
  repo: RepoSummary;
  topics: string[];
  latestRelease?: { name: string | null; tag_name: string; published_at: string | null } | null;
  contributors: Array<{ login: string; contributions: number }>;
}) {
  return (
    <aside class="desk__facts facts">
      <div class="facts__block">
        <h2 class="facts__title">About</h2>
        <p class={props.repo.description ? "small" : "small muted"}>
          {props.repo.description || "No description yet."}
        </p>
        {props.topics.length > 0 ? (
          <div class="cluster row-gap">
            {props.topics.map((topic) => (
              <a class="tag" href={`/search?q=${encodeURIComponent(`topic:${topic}`)}`}>
                {topic}
              </a>
            ))}
          </div>
        ) : null}
        {props.repo.homepage ? (
          <div class="cluster row-gap">
            <a class="facts__link" href={props.repo.homepage} rel="nofollow noopener">
              {props.repo.homepage}
            </a>
          </div>
        ) : null}
      </div>

      {props.latestRelease ? (
        <div class="facts__block">
          <h2 class="facts__title">Releases</h2>
          <p class="small">
            <b>{props.latestRelease.name || props.latestRelease.tag_name}</b>{" "}
            <span class="pill pill--open">Latest</span>
          </p>
          {props.latestRelease.published_at ? (
            <p class="small muted">
              <RelativeTime value={props.latestRelease.published_at} />
            </p>
          ) : null}
        </div>
      ) : null}

      {props.contributors.length > 0 ? (
        <div class="facts__block">
          <h2 class="facts__title">
            Contributors <span class="pill">{props.contributors.length}</span>
          </h2>
          <div class="stack-avatars">
            {props.contributors.slice(0, 8).map((person) => (
              <Avatar login={person.login} size={28} />
            ))}
          </div>
        </div>
      ) : null}
    </aside>
  );
}
