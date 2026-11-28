import { FileIcon, FolderIcon } from "../file-icon";
import { Icon } from "../icons";
import { Avatar } from "./labels";
import { RepoAvatar } from "./repo-avatar";
import { Empty, Markdown } from "./markdown";
import { RelativeTime } from "./time";
import { RepoFacts } from "./repo-facts";
import { VisibilityPill } from "./visibility";
import type { RepoSummary } from "./visibility";

export function RepoPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  readme?: string | null;
  readmeName?: string | null;
  branches: Array<{ name: string }>;
  tags?: Array<{ name: string }>;
  entries?: Array<{ name: string; path: string; type: string }>;
  /** The tree stopped before its end; the list says so rather than look complete. */
  treeTruncated?: boolean;
  head?: {
    sha: string;
    commit: { message: string; author: { name: string; date: string } };
  } | null;
  latestRelease?: { name: string | null; tag_name: string; published_at: string | null } | null;
  contributors?: Array<{ login: string; contributions: number }>;
  /** The default branch head's checks, rolled into one claim (or absent when there are none). */
  checks?: { tone: "open" | "warn" | "fail"; label: string };
}) {
  const base = `/${props.repo.full_name}`;
  const ref = props.repo.default_branch ?? "main";
  const tags = props.tags ?? [];
  const entries = props.entries ?? [];
  const head = props.head ?? null;
  const owner = props.repo.full_name.split("/")[0] ?? props.repo.name;
  const topics = props.repo.topics ?? [];
  const contributors = props.contributors ?? [];

  return (
    <>
      <div class="page__head">
        {/* The icon leads the name, the way a face leads a person's (0108). Absent, the
            head is exactly what it was before an icon was possible. */}
        <div class="repo-head">
          {props.repo.avatar ? (
            <RepoAvatar repo={props.repo.full_name} version={props.repo.avatar} size={40} />
          ) : null}
          <div>
            <h1 class="crumbs crumbs--lg">
              <a href={`/${owner}`}>{owner}</a>
              <span class="crumbs__sep">/</span>
              <span>{props.repo.name}</span>
            </h1>
            <div class="cluster row-gap">
              <VisibilityPill visibility={props.repo.visibility} private={props.repo.private} />
              {props.repo.archived ? <span class="pill pill--draft">Archived</span> : null}
            </div>
          </div>
        </div>

        <div class="cluster">
          {typeof props.repo.viewer_starred === "boolean" ? (
            <>
              <form
                method="post"
                action={`${base}/${props.repo.viewer_watching ? "unwatch" : "watch"}`}
              >
                <button
                  class="btn btn--count"
                  type="submit"
                  aria-pressed={props.repo.viewer_watching}
                >
                  <Icon name={props.repo.viewer_watching ? "eye-solid" : "eye"} size={16} />
                  {props.repo.viewer_watching ? "Watching" : "Watch"}
                  <span class="pill pill--plain">{props.repo.subscribers_count ?? 0}</span>
                </button>
              </form>
              <form
                method="post"
                action={`${base}/${props.repo.viewer_starred ? "unstar" : "star"}`}
              >
                <button
                  class="btn btn--count"
                  type="submit"
                  aria-pressed={props.repo.viewer_starred}
                >
                  <Icon name={props.repo.viewer_starred ? "star-solid" : "star"} size={16} />
                  {props.repo.viewer_starred ? "Starred" : "Star"}
                  <span class="pill pill--plain">{props.repo.stargazers_count ?? 0}</span>
                </button>
              </form>
            </>
          ) : null}
          {props.repo.clone_url ? (
            <details class="menu">
              <summary class="menu__trigger btn">
                <Icon name="code" size={16} />
                Clone
              </summary>
              <div class="menu__panel">
                <code class="menu__item">git clone {props.repo.clone_url}</code>
                <a class="menu__item" href={`${base}/archive/${encodeURIComponent(ref)}.zip`}>
                  Download ZIP
                </a>
              </div>
            </details>
          ) : null}
        </div>
      </div>

      {props.repo.description ? <p class="lede row-gap">{props.repo.description}</p> : null}

      <div class="cluster row-gap-lg">
        <label class="visually-hidden" for="ref-switch">
          Branch
        </label>
        <select class="select" id="ref-switch" data-base={base}>
          {props.branches.length === 0 ? <option>{ref}</option> : null}
          {props.branches.map((branch) => (
            <option value={branch.name} selected={branch.name === ref}>
              {branch.name}
            </option>
          ))}
          {tags.map((tag) => (
            <option value={tag.name} selected={tag.name === ref}>
              {tag.name}
            </option>
          ))}
        </select>
        <a class="pill" href={`${base}/branches`}>
          <b class="num">{props.branches.length}</b>{" "}
          {props.branches.length === 1 ? "branch" : "branches"}
        </a>
        {tags.length > 0 ? (
          <a class="pill" href={`${base}/tags`}>
            <b class="num">{tags.length}</b> {tags.length === 1 ? "tag" : "tags"}
          </a>
        ) : null}
        {props.checks ? (
          <span class={`state state--${props.checks.tone}`}>
            <span class="dot" />
            {props.checks.label}
          </span>
        ) : null}
      </div>

      <div class="desk desk--two row-gap-lg">
        <div class="desk__main">
          <section class="card">
            {head ? (
              <div class="card__head">
                <div class="cluster">
                  <span class="avatar avatar--sm" aria-hidden="true">
                    <Avatar login={head.commit.author.name} size={24} />
                  </span>
                  <b>{head.commit.author.name}</b>
                  <span class="muted">{head.commit.message.split("\n")[0]}</span>
                </div>
                <div class="cluster">
                  <span class="sha">{head.sha.slice(0, 7)}</span>
                  <span class="muted small">
                    <RelativeTime value={head.commit.author.date} />
                  </span>
                  <a class="btn btn--sm" href={`${base}/commits/${ref}`}>
                    <Icon name="history" size={15} />
                    History
                  </a>
                </div>
              </div>
            ) : null}

            {props.treeTruncated ? (
              <p class="notice notice--warn" style="margin: var(--s4)">
                <Icon name="circle-alert" size={16} />
                <span>
                  This tree is too large to list in full. The rows stop where the server stopped,
                  and the rest is not counted.
                </span>
              </p>
            ) : null}
            {entries.length > 0 ? (
              <ul class="list">
                {entries.map((entry) => (
                  <li class="list__row">
                    <span
                      class={entry.type === "dir" ? "list__icon list__icon--dir" : "list__icon"}
                    >
                      {entry.type === "dir" ? (
                        <FolderIcon name={entry.name} size={19} />
                      ) : (
                        <FileIcon name={entry.name} size={19} />
                      )}
                    </span>
                    <div class="list__main">
                      <div class="list__title">
                        <a
                          href={`${base}/${entry.type === "dir" ? "tree" : "blob"}/${ref}/${entry.path}`}
                        >
                          {entry.name}
                          {entry.type === "dir" ? "/" : ""}
                        </a>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div class="card__body">
                <Empty>This repository is empty. Push a branch and it will appear here.</Empty>
              </div>
            )}
          </section>

          {props.readme ? (
            <section class="card">
              <div class="card__head">
                <span class="card__title">{props.readmeName ?? "README.md"}</span>
                <div class="cluster">
                  <a
                    class="btn btn--sm"
                    href={`${base}/blob/${ref}/${props.readmeName ?? "README.md"}`}
                  >
                    <Icon name="file" size={15} />
                    View
                  </a>
                </div>
              </div>
              <div class="card__body">
                <div class="prose">
                  <Markdown source={props.readme} demote />
                </div>
              </div>
            </section>
          ) : entries.length > 0 ? (
            <section class="card">
              <div class="card__body">
                <Empty>This repository has no README yet.</Empty>
              </div>
            </section>
          ) : null}
        </div>

        <RepoFacts
          repo={props.repo}
          topics={topics}
          latestRelease={props.latestRelease}
          contributors={contributors}
        />
      </div>

      <script
        dangerouslySetInnerHTML={{
          __html: `(function () {
  var select = document.getElementById("ref-switch");
  if (!select) return;
  select.addEventListener("change", function () {
    window.location.href = select.getAttribute("data-base") + "/tree/" + encodeURIComponent(select.value);
  });
})();`,
        }}
      />
    </>
  );
}
