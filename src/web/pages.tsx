import type { Child } from "hono/jsx";

import { renderMarkdown } from "../lib/markdown";

export interface RepoSummary {
  full_name: string;
  name: string;
  description?: string | null;
  private?: boolean;
  default_branch?: string;
  updated_at?: string;
  pushed_at?: string;
}

export function Avatar(props: { login: string; size?: number }) {
  const size = props.size ?? 24;
  return (
    <span
      class="avatar"
      style={`width:${size}px;height:${size}px;font-size:${Math.round(size / 2)}px`}
      aria-hidden="true"
    >
      {props.login.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function RelativeTime(props: { value?: string | number }) {
  if (props.value === undefined || props.value === null) return <span>—</span>;
  const date = new Date(props.value);
  return <time datetime={date.toISOString()}>{date.toISOString().slice(0, 10)}</time>;
}

export function Markdown(props: { source: string }) {
  return (
    <div
      class="markdown-body"
      dangerouslySetInnerHTML={{ __html: renderMarkdown(props.source) }}
    />
  );
}

export function Empty(props: { children: Child }) {
  return <div class="empty">{props.children}</div>;
}

export function RepoHeader(props: { repo: RepoSummary; active: string }) {
  const base = `/${props.repo.full_name}`;
  const tab = (name: string, href: string, label: string) => (
    <a class={props.active === name ? "tab active" : "tab"} href={href}>
      {label}
    </a>
  );

  return (
    <div class="repo-header">
      <div class="repo-title">
        <span class="repo-icon" aria-hidden="true">
          ▦
        </span>
        <a href={`/${props.repo.full_name.split("/")[0]}`}>
          {props.repo.full_name.split("/")[0]}
        </a>
        <span>/</span>
        <strong>{props.repo.name}</strong>
        <span class={props.repo.private ? "pill private" : "pill public"}>
          {props.repo.private ? "Private" : "Public"}
        </span>
      </div>
      <nav class="tabs">
        {tab("code", base, "Code")}
        {tab("issues", `${base}/issues`, "Issues")}
        {tab("pulls", `${base}/pulls`, "Pull requests")}
        {tab("commits", `${base}/commits/${props.repo.default_branch ?? "main"}`, "Commits")}
        {tab("branches", `${base}/branches`, "Branches")}
        {tab("tags", `${base}/tags`, "Tags")}
        {tab("settings", `${base}/settings`, "Settings")}
      </nav>
    </div>
  );
}

export function HomePage(props: { repos: RepoSummary[]; viewer: string | null }) {
  return (
    <div class="home">
      <div class="home-heading">
        <h1>Repositories</h1>
        {props.viewer ? <a class="button" href="/new">New repository</a> : null}
      </div>

      {props.repos.length === 0 ? (
        <Empty>
          {props.viewer
            ? "No repositories yet. Create one, or push to an existing one."
            : "Sign in to see your repositories."}
        </Empty>
      ) : (
        <ul class="repo-list">
          {props.repos.map((repo) => (
            <li>
              <div>
                <a class="repo-name" href={`/${repo.full_name}`}>
                  {repo.full_name}
                </a>
                <span class={repo.private ? "pill private" : "pill public"}>
                  {repo.private ? "Private" : "Public"}
                </span>
                {repo.description ? <p class="repo-description">{repo.description}</p> : null}
              </div>
              <div class="repo-meta">
                Updated <RelativeTime value={repo.pushed_at ?? repo.updated_at} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LoginPage(props: { devLogin: boolean; error?: string }) {
  return (
    <div class="auth-card">
      <h1>Sign in to Korrekt</h1>
      {props.error ? <div class="flash error">{props.error}</div> : null}
      {props.devLogin ? (
        <form method="post" action="/login" class="stack">
          <p class="muted">
            Development sign-in. It makes a session from whatever identity you type; never
            enable it on a host other people can reach.
          </p>
          <label>
            Login
            <input name="login" required autocomplete="username" placeholder="octocat" />
          </label>
          <label>
            Subject
            <input name="sub" placeholder="user-1" />
          </label>
          <label>
            Name
            <input name="name" placeholder="Octo Cat" />
          </label>
          <label>
            Email
            <input name="email" type="email" placeholder="octo@example.com" />
          </label>
          <label>
            Groups
            <input name="groups" placeholder="korrekt:acme:write, korrekt:acme:read" />
          </label>
          <button class="button primary" type="submit">
            Sign in
          </button>
        </form>
      ) : (
        <p class="muted">
          Browser sign-in needs an OIDC issuer. Until one is configured, use an access
          token with <code>git</code> and <code>gh</code>, or set
          <code> KORREKT_DEV_LOGIN=1</code> for local work.
        </p>
      )}
    </div>
  );
}

export function TokensPage(props: {
  viewer: string;
  token?: string;
  flash?: string;
}) {
  return (
    <div class="settings">
      <h1>Access tokens</h1>
      <p class="muted">
        A token is the Git password and the <code>gh</code> token. It is shown once and
        never stored; revoking it records its identifier.
      </p>

      {props.flash ? <div class="flash">{props.flash}</div> : null}
      {props.token ? (
        <div class="token-box">
          <code>{props.token}</code>
        </div>
      ) : null}

      <form method="post" action="/settings/tokens" class="stack">
        <label>
          Label
          <input name="label" placeholder="Laptop" />
        </label>
        <label>
          Days
          <input name="days" type="number" min="1" max="365" value="30" />
        </label>
        <button class="button primary" type="submit">
          Create token
        </button>
      </form>

      <h2>Revoke a token</h2>
      <form method="post" action="/settings/tokens/revoke" class="stack">
        <label>
          Token
          <input name="token" placeholder="k1.…" required />
        </label>
        <button class="button" type="submit">
          Revoke
        </button>
      </form>
    </div>
  );
}

export function RepoPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  readme?: string | null;
  branches: Array<{ name: string }>;
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active="code" />
      <div class="repo-body">
        <aside class="repo-sidebar">
          <h2>Branches</h2>
          <ul>
            {props.branches.slice(0, 10).map((branch) => (
              <li>
                <a href={`/${props.repo.full_name}/tree/${branch.name}`}>{branch.name}</a>
              </li>
            ))}
          </ul>
        </aside>
        <section class="repo-main">
          {props.readme ? (
            <div class="readme">
              <div class="readme-header">README.md</div>
              <Markdown source={props.readme} />
            </div>
          ) : (
            <Empty>This repository has no README yet.</Empty>
          )}
        </section>
      </div>
    </>
  );
}

export function TreePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  entries: Array<{ name: string; path: string; type: string; size?: number }>;
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active="code" />
      <div class="path-bar">
        <a href={`/${props.repo.full_name}/tree/${props.ref}`}>{props.repo.full_name}</a>
        {props.path
          ? props.path.split("/").map((part, index, all) => (
              <>
                <span>/</span>
                <a href={`/${props.repo.full_name}/tree/${props.ref}/${all.slice(0, index + 1).join("/")}`}>
                  {part}
                </a>
              </>
            ))
          : null}
      </div>
      <table class="file-table">
        <tbody>
          {props.entries.map((entry) => (
            <tr>
              <td class="file-icon">{entry.type === "dir" ? "▸" : "▤"}</td>
              <td>
                <a
                  href={`/${props.repo.full_name}/${entry.type === "dir" ? "tree" : "blob"}/${props.ref}/${entry.path}`}
                >
                  {entry.name}
                </a>
              </td>
              <td class="file-size">{entry.type === "dir" ? "" : entry.size ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function BlobPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  text: string;
  markdown: boolean;
}) {
  const lines = props.text.split("\n");
  return (
    <>
      <RepoHeader repo={props.repo} active="code" />
      <div class="path-bar">
        <a href={`/${props.repo.full_name}/tree/${props.ref}`}>{props.repo.full_name}</a>
        {props.path.split("/").map((part, index, all) => (
          <>
            <span>/</span>
            <a href={`/${props.repo.full_name}/blob/${props.ref}/${all.slice(0, index + 1).join("/")}`}>
              {part}
            </a>
          </>
        ))}
        <span class="spacer" />
        <a href={`/${props.repo.full_name}/raw/${props.ref}/${props.path}`}>Raw</a>
      </div>
      {props.markdown ? (
        <div class="readme">
          <div class="readme-header">{props.path.split("/").pop()}</div>
          <Markdown source={props.text} />
        </div>
      ) : (
        <div class="code-view">
          <table>
            <tbody>
              {lines.map((line, index) => (
                <tr>
                  <td class="line-number">{index + 1}</td>
                  <td class="line-code">
                    <code>{line === "" ? " " : line}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function CommitsPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  commits: Array<{
    sha: string;
    commit: {
      message: string;
      author: { name: string; date: string };
    };
  }>;
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active="commits" />
      <h1>Commits on {props.ref}</h1>
      <ul class="commit-list">
        {props.commits.map((commit) => (
          <li>
            <div>
              <a class="commit-title" href={`/${props.repo.full_name}/commit/${commit.sha}`}>
                {commit.commit.message.split("\n")[0]}
              </a>
              <span class="muted">
                {commit.commit.author.name} · {commit.commit.author.date.slice(0, 10)}
              </span>
            </div>
            <code class="sha">{commit.sha.slice(0, 7)}</code>
          </li>
        ))}
      </ul>
    </>
  );
}

export function CommitPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  commit: {
    sha: string;
    commit: { message: string; author: { name: string; email: string; date: string } };
  };
  files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active="commits" />
      <div class="commit-header">
        <h1>{props.commit.commit.message.split("\n")[0]}</h1>
        <p class="muted">
          {props.commit.commit.author.name} committed on{" "}
          {props.commit.commit.author.date.slice(0, 10)} ·{" "}
          <code>{props.commit.sha.slice(0, 7)}</code>
        </p>
      </div>
      <div class="commit-message markdown-body">
        <pre>{props.commit.commit.message}</pre>
      </div>
      <ul class="changed-files">
        {props.files.map((file) => (
          <li>
            <span class={`status ${file.status}`}>{file.status}</span>
            <code>{file.filename}</code>
            <span class="muted">+{file.additions} −{file.deletions}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

export function ListPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  active: string;
  title: string;
  items: Array<{ name: string; href: string; meta?: string }>;
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active={props.active} />
      <h1>{props.title}</h1>
      {props.items.length === 0 ? (
        <Empty>Nothing here yet.</Empty>
      ) : (
        <ul class="simple-list">
          {props.items.map((item) => (
            <li>
              <a href={item.href}>{item.name}</a>
              {item.meta ? <span class="muted"> {item.meta}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function NewRepoPage(props: { viewer: string }) {
  return (
    <div class="auth-card wide">
      <h1>New repository</h1>
      <form method="post" action="/new" class="stack">
        <label>
          Owner
          <input name="owner" value={props.viewer} required />
        </label>
        <label>
          Name
          <input name="name" required placeholder="widgets" />
        </label>
        <label>
          Description
          <input name="description" placeholder="What is this for?" />
        </label>
        <label class="check">
          <input type="checkbox" name="private" value="1" /> Private
        </label>
        <label class="check">
          <input type="checkbox" name="auto_init" value="1" checked /> Add a README
        </label>
        <button class="button primary" type="submit">
          Create repository
        </button>
      </form>
    </div>
  );
}

export function ErrorPage(props: { status: number; message: string }) {
  return (
    <div class="error-page">
      <h1>{props.status}</h1>
      <p>{props.message}</p>
      <a class="button" href="/">
        Back to repositories
      </a>
    </div>
  );
}

export interface IssueSummary {
  number: number;
  title: string;
  state: string;
  user?: { login: string } | null;
  labels: Array<{ name: string; color: string }>;
  comments: number;
  updated_at: string;
  pull_request?: unknown;
}

export function IssueListPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issues: IssueSummary[];
  state: string;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <RepoHeader repo={props.repo} active="issues" />
      <div class="list-heading">
        <div class="state-tabs">
          <a class={props.state === "open" ? "state-tab active" : "state-tab"} href={`${base}/issues`}>
            Open
          </a>
          <a class={props.state === "closed" ? "state-tab active" : "state-tab"} href={`${base}/issues?state=closed`}>
            Closed
          </a>
        </div>
        <a class="button primary" href={`${base}/issues/new`}>
          New issue
        </a>
      </div>
      {props.issues.length === 0 ? (
        <Empty>No issues match this view.</Empty>
      ) : (
        <ul class="issue-list">
          {props.issues.map((issue) => (
            <li>
              <span class={`issue-state ${issue.state}`}>{issue.state === "open" ? "◉" : "✓"}</span>
              <div class="issue-body">
                <a class="issue-title" href={`${base}/issues/${issue.number}`}>
                  {issue.title}
                </a>
                <div class="issue-labels">
                  {issue.labels.map((label) => (
                    <span class="label-chip" style={`--label:#${label.color}`}>
                      {label.name}
                    </span>
                  ))}
                </div>
                <div class="muted">
                  #{issue.number} opened by {issue.user?.login ?? "unknown"} · updated{" "}
                  <RelativeTime value={issue.updated_at} />
                </div>
              </div>
              <span class="issue-comments" title="comments">
                {issue.comments}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function IssuePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issue: IssueSummary & {
    body: string;
    created_at: string;
    assignees: Array<{ login: string }>;
    milestone?: { title: string } | null;
  };
  comments: Array<{
    id: number;
    body: string;
    created_at: string;
    user?: { login: string } | null;
  }>;
  viewer: string | null;
}) {
  const base = `/${props.repo.full_name}`;
  const open = props.issue.state === "open";

  return (
    <>
      <RepoHeader repo={props.repo} active="issues" />
      <div class="issue-heading">
        <h1>
          {props.issue.title} <span class="muted">#{props.issue.number}</span>
        </h1>
        <span class={open ? "state-pill open" : "state-pill closed"}>
          {open ? "Open" : "Closed"}
        </span>
      </div>

      <div class="issue-layout">
        <div class="issue-main">
          <article class="comment">
            <header>
              <Avatar login={props.issue.user?.login ?? "unknown"} />
              <strong>{props.issue.user?.login ?? "unknown"}</strong>
              <span class="muted">opened <RelativeTime value={props.issue.created_at} /></span>
            </header>
            <Markdown source={props.issue.body || "_No description provided._"} />
          </article>

          {props.comments.map((comment) => (
            <article class="comment">
              <header>
                <Avatar login={comment.user?.login ?? "unknown"} />
                <strong>{comment.user?.login ?? "unknown"}</strong>
                <span class="muted">commented <RelativeTime value={comment.created_at} /></span>
              </header>
              <Markdown source={comment.body} />
            </article>
          ))}

          {props.viewer ? (
            <form class="comment-form" method="post" action={`${base}/issues/${props.issue.number}/comments`}>
              <h2>Add a comment</h2>
              <textarea name="body" rows={6} required placeholder="Leave a comment" />
              <button class="button primary" type="submit">
                Comment
              </button>
            </form>
          ) : (
            <p class="muted">
              <a href="/login">Sign in</a> to comment.
            </p>
          )}
        </div>

        <aside class="issue-sidebar">
          <h2>Labels</h2>
          <div class="issue-labels">
            {props.issue.labels.map((label) => (
              <span class="label-chip" style={`--label:#${label.color}`}>
                {label.name}
              </span>
            ))}
          </div>
          {props.viewer ? (
            <form method="post" action={`${base}/issues/${props.issue.number}/labels`} class="stack compact">
              <input name="labels" placeholder="bug, ui" />
              <button class="button" type="submit">
                Add labels
              </button>
            </form>
          ) : null}

          <h2>Assignees</h2>
          {props.issue.assignees.length === 0 ? (
            <p class="muted">No one assigned.</p>
          ) : (
            <ul class="plain">
              {props.issue.assignees.map((assignee) => (
                <li>
                  <Avatar login={assignee.login} /> {assignee.login}
                </li>
              ))}
            </ul>
          )}

          {props.issue.milestone ? (
            <>
              <h2>Milestone</h2>
              <p>{props.issue.milestone.title}</p>
            </>
          ) : null}

          {props.viewer ? (
            <form method="post" action={`${base}/issues/${props.issue.number}/state`}>
              <input type="hidden" name="state" value={open ? "closed" : "open"} />
              <button class="button" type="submit">
                {open ? "Close issue" : "Reopen issue"}
              </button>
            </form>
          ) : null}
        </aside>
      </div>
    </>
  );
}

export function NewIssuePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active="issues" />
      <div class="auth-card wide">
        <h1>New issue</h1>
        <form method="post" action={`/${props.repo.full_name}/issues`} class="stack">
          <label>
            Title
            <input name="title" required placeholder="Something is wrong" />
          </label>
          <label>
            Description
            <textarea name="body" rows={10} placeholder="What happened?" />
          </label>
          <label>
            Labels
            <input name="labels" placeholder="bug, ui" />
          </label>
          <label>
            Assignees
            <input name="assignees" placeholder="octocat" />
          </label>
          <button class="button primary" type="submit">
            Create issue
          </button>
        </form>
      </div>
    </>
  );
}

export interface PullSummary {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  user?: { login: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
  mergeable?: boolean | null;
  mergeable_state?: string;
  merged_at?: string | null;
  created_at: string;
  updated_at: string;
}

export function PullListPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pulls: PullSummary[];
  state: string;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <RepoHeader repo={props.repo} active="pulls" />
      <div class="list-heading">
        <div class="state-tabs">
          <a class={props.state === "open" ? "state-tab active" : "state-tab"} href={`${base}/pulls`}>
            Open
          </a>
          <a class={props.state === "closed" ? "state-tab active" : "state-tab"} href={`${base}/pulls?state=closed`}>
            Closed
          </a>
        </div>
        <a class="button primary" href={`${base}/pulls/new`}>
          New pull request
        </a>
      </div>
      {props.pulls.length === 0 ? (
        <Empty>No pull requests match this view.</Empty>
      ) : (
        <ul class="issue-list">
          {props.pulls.map((pull) => (
            <li>
              <span class={`issue-state ${pull.state === "open" ? "open" : "closed"}`}>
                {pull.state === "merged" ? "⇥" : pull.state === "open" ? "◉" : "✓"}
              </span>
              <div class="issue-body">
                <a class="issue-title" href={`${base}/pull/${pull.number}`}>
                  {pull.title}
                </a>
                <div class="muted">
                  #{pull.number} {pull.state} by {pull.user?.login ?? "unknown"} ·{" "}
                  {pull.head.ref} → {pull.base.ref} · updated{" "}
                  <RelativeTime value={pull.updated_at} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function NewPullPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  branches: Array<{ name: string }>;
}) {
  return (
    <>
      <RepoHeader repo={props.repo} active="pulls" />
      <div class="auth-card wide">
        <h1>New pull request</h1>
        <form method="post" action={`/${props.repo.full_name}/pulls`} class="stack">
          <label>
            Base branch
            <select name="base">
              {props.branches.map((branch) => (
                <option value={branch.name} selected={branch.name === props.repo.default_branch}>
                  {branch.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Compare branch
            <select name="head">
              {props.branches.map((branch) => (
                <option value={branch.name} selected={branch.name !== props.repo.default_branch}>
                  {branch.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Title
            <input name="title" required placeholder="Add a feature" />
          </label>
          <label>
            Description
            <textarea name="body" rows={8} placeholder="What does this change?" />
          </label>
          <button class="button primary" type="submit">
            Create pull request
          </button>
        </form>
      </div>
    </>
  );
}

export function PullPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pull: PullSummary & { body: string; merged_by?: { login: string } | null; merge_commit_sha?: string | null };
  files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
  reviews: Array<{
    id: number;
    body: string;
    state: string;
    submitted_at: string;
    user?: { login: string } | null;
  }>;
  comments: Array<{
    id: number;
    body: string;
    path: string;
    line?: number;
    created_at: string;
    user?: { login: string } | null;
  }>;
  viewer: string | null;
  mergeable: boolean;
  mergeMessage: string;
}) {
  const base = `/${props.repo.full_name}`;
  const open = props.pull.state === "open";
  const merged = props.pull.state === "merged";

  return (
    <>
      <RepoHeader repo={props.repo} active="pulls" />
      <div class="issue-heading">
        <h1>
          {props.pull.title} <span class="muted">#{props.pull.number}</span>
        </h1>
        <span class={merged ? "state-pill merged" : open ? "state-pill open" : "state-pill closed"}>
          {merged ? "Merged" : open ? "Open" : "Closed"}
        </span>
      </div>
      <p class="muted">
        {props.pull.user?.login ?? "unknown"} wants to merge{" "}
        <code>{props.pull.head.ref}</code> into <code>{props.pull.base.ref}</code>
      </p>

      <div class="issue-layout">
        <div class="issue-main">
          <article class="comment">
            <header>
              <Avatar login={props.pull.user?.login ?? "unknown"} />
              <strong>{props.pull.user?.login ?? "unknown"}</strong>
              <span class="muted">opened <RelativeTime value={props.pull.created_at} /></span>
            </header>
            <Markdown source={props.pull.body || "_No description provided._"} />
          </article>

          <h2>Changed files</h2>
          <ul class="changed-files">
            {props.files.map((file) => (
              <li>
                <span class={`status ${file.status}`}>{file.status}</span>
                <code>{file.filename}</code>
                <span class="muted">+{file.additions} −{file.deletions}</span>
              </li>
            ))}
          </ul>

          <h2>Reviews</h2>
          {props.reviews.length === 0 ? (
            <p class="muted">No reviews yet.</p>
          ) : (
            props.reviews.map((review) => (
              <article class="comment">
                <header>
                  <Avatar login={review.user?.login ?? "unknown"} />
                  <strong>{review.user?.login ?? "unknown"}</strong>
                  <span class={`review-state ${review.state.toLowerCase()}`}>{review.state}</span>
                  <span class="muted"><RelativeTime value={review.submitted_at} /></span>
                </header>
                {review.body ? <Markdown source={review.body} /> : null}
              </article>
            ))
          )}

          {props.comments.length > 0 ? (
            <>
              <h2>Review comments</h2>
              {props.comments.map((comment) => (
                <article class="comment">
                  <header>
                    <Avatar login={comment.user?.login ?? "unknown"} />
                    <strong>{comment.user?.login ?? "unknown"}</strong>
                    <code>{comment.path}{comment.line ? `:${comment.line}` : ""}</code>
                  </header>
                  <Markdown source={comment.body} />
                </article>
              ))}
            </>
          ) : null}

          {props.viewer && open ? (
            <form class="comment-form" method="post" action={`${base}/pull/${props.pull.number}/reviews`}>
              <h2>Leave a review</h2>
              <textarea name="body" rows={5} placeholder="Explain your review" />
              <div class="button-row">
                <button class="button" name="event" value="COMMENT" type="submit">
                  Comment
                </button>
                <button class="button primary" name="event" value="APPROVE" type="submit">
                  Approve
                </button>
                <button class="button danger" name="event" value="REQUEST_CHANGES" type="submit">
                  Request changes
                </button>
              </div>
            </form>
          ) : null}
        </div>

        <aside class="issue-sidebar">
          <h2>Merge</h2>
          {merged ? (
            <p class="merged-box">
              Merged as <code>{props.pull.merge_commit_sha?.slice(0, 7)}</code>
              {props.pull.merged_by ? ` by ${props.pull.merged_by.login}` : ""}.
            </p>
          ) : !open ? (
            <p class="muted">This pull request is closed.</p>
          ) : props.viewer ? (
            <>
              <p class={props.mergeable ? "merge-ready" : "merge-blocked"}>
                {props.mergeMessage}
              </p>
              <form method="post" action={`${base}/pull/${props.pull.number}/merge`}>
                <input type="hidden" name="merge_method" value="squash" />
                <button class="button primary" type="submit" disabled={!props.mergeable}>
                  Squash and merge
                </button>
              </form>
              <form method="post" action={`${base}/pull/${props.pull.number}/state`}>
                <input type="hidden" name="state" value="closed" />
                <button class="button" type="submit">Close pull request</button>
              </form>
            </>
          ) : (
            <p class="muted"><a href="/login">Sign in</a> to merge.</p>
          )}

          <h2>Commits</h2>
          <p class="muted">{props.pull.head.sha.slice(0, 7)} → {props.pull.base.sha.slice(0, 7)}</p>
        </aside>
      </div>
    </>
  );
}
