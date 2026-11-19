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
