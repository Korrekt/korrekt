import { Icon } from "../icons";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import type { RepoSummary } from "./visibility";

export function SearchPage(props: {
  query: string;
  repos: RepoSummary[];
  issues: Array<{
    number: number;
    title: string;
    state: string;
    html_url: string;
    repository_url: string;
    user?: { login: string } | null;
    pull_request?: unknown;
  }>;
  viewer: string | null;
  code?: Array<{
    name: string;
    path: string;
    html_url: string;
    repository: { full_name: string };
    text_matches?: Array<{ fragment: string }>;
  }>;
}) {
  return (
    <div>
      <PageHeader title={`Search results for “${props.query}”`} />
      <section class="card">
        <div class="card__head">
          <span class="card__title">Code</span>
          <div class="cluster">
            <span class="pill">{(props.code ?? []).length}</span>
          </div>
        </div>
        {props.code && props.code.length > 0 ? (
          <ul class="list">
            {props.code.map((file) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="file" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={file.html_url}>
                      <code>{file.path}</code>
                    </a>
                  </div>
                  <div class="list__meta">{file.repository.full_name}</div>
                  {file.text_matches?.[0]?.fragment ? (
                    <pre class="search-fragment">{file.text_matches[0].fragment}</pre>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div class="card__body">
            <Empty>No code matches.</Empty>
          </div>
        )}
      </section>

      <section class="card">
        <div class="card__head">
          <span class="card__title">Repositories</span>
          <div class="cluster">
            <span class="pill">{props.repos.length}</span>
          </div>
        </div>
        {props.repos.length === 0 ? (
          <div class="card__body">
            <Empty>No repositories match.</Empty>
          </div>
        ) : (
          <ul class="list">
            {props.repos.map((repo) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="repo" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${repo.full_name}`}>{repo.full_name}</a>
                  </div>
                  {repo.description ? <div class="list__meta">{repo.description}</div> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section class="card">
        <div class="card__head">
          <span class="card__title">Issues and pull requests</span>
          <div class="cluster">
            <span class="pill">{props.issues.length}</span>
          </div>
        </div>
        {props.issues.length === 0 ? (
          <div class="card__body">
            <Empty>No issues or pull requests match.</Empty>
          </div>
        ) : (
          <ul class="list">
            {props.issues.map((issue) => (
              <li class="list__row">
                <span
                  class={
                    issue.state === "open"
                      ? "state state--open state__icon"
                      : "state state--shut state__icon"
                  }
                  aria-label={issue.state}
                >
                  <Icon name={issue.state === "open" ? "open" : "shut"} size={22} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={issue.html_url}>
                      {issue.pull_request ? "PR" : "Issue"} #{issue.number}: {issue.title}
                    </a>
                  </div>
                  <div class="list__meta">
                    {issue.repository_url.split("/").slice(-2).join("/")} ·{" "}
                    {issue.user?.login ?? "unknown"}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
