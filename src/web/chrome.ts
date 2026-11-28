import type { IconName } from "./icons";
import { canRead, type Access } from "../policy/access";
import { visibilityOf, type Visibility } from "../store/types";

/**
 * Where the shell is, and what belongs to it (0065).
 *
 * The framework's second header row is not a site menu: it is whatever the place you are
 * in owns. Inside a repository that is the repository's own tabs — Code, Issues, Pull
 * requests and the rest — and the section menu only appears where there is no narrower
 * context. The consequence is that a repository page must never draw the tabs itself:
 * two tab rows, one black and one on paper, is what a product looks like when it has two
 * navigations and believes it has one.
 */

export interface ShellContext {
  icon: IconName;
  /** The owner the crumb starts from, e.g. `octocat`. */
  owner: string;
  /** The leaf inside the owner, e.g. the repository name. */
  leaf?: string;
  href: string;
  /** The repository's icon hash (0108); absent means the shell draws its glyph. */
  avatar?: string;
}

/**
 * One place the scope picker can switch to.
 *
 * The picker is the pill beside the logo: it names the place the header is describing, and
 * the chevron that used to promise a menu now opens the list of places. A scope is a
 * repository, and "all repositories" is the scope of the pages that are about none in
 * particular — so a reader always has one pill that says where they are and can go
 * elsewhere without going home first.
 */
export interface ScopeChoice {
  href: string;
  /** What the row says, e.g. `octocat/enroute-041`. */
  label: string;
  icon: IconName;
  /** True for the place being rendered, which the panel marks and the pill names. */
  current?: boolean;
  /** Private repositories are named as such: the lock is the reason to look twice. */
  locked?: boolean;
  /** The icon's version, so the panel draws the repository's face rather than a glyph. */
  avatar?: string;
}

/** The most a header menu should list before it becomes a page of its own. */
const SCOPE_LIMIT = 8;

/**
 * The scopes for one request: every repository the caller may read, newest first, and
 * "all repositories" above them.
 *
 * It reads the projection, never the API: the shell is drawn on every page, and a header
 * that costs a request per page is a header that shows up in the latency of everything.
 */
export function scopeChoices(
  repositories: Array<{
    key: string;
    visibility?: Visibility;
    private?: boolean;
    updatedAt: number;
    avatar?: string;
  }>,
  access: Access,
  currentKey?: string,
): ScopeChoice[] {
  const readable = repositories
    .filter((meta) => canRead(access, meta.key, meta))
    .sort((left, right) => right.updatedAt - left.updatedAt);

  // The current repository is always listed, even when newer ones push it past the cap:
  // the panel is a map, and the place you are is the one mark you must not lose.
  const shown = readable.slice(0, SCOPE_LIMIT);
  const current = currentKey ? readable.find((meta) => meta.key === currentKey) : undefined;
  const listed = current && !shown.includes(current) ? [...shown, current] : shown;

  return [
    {
      href: "/",
      label: "All repositories",
      icon: "globe",
      ...(currentKey ? {} : { current: true }),
    },
    ...listed.map((meta) => ({
      href: `/${meta.key}`,
      label: meta.key,
      icon: "repo" as IconName,
      ...(meta.key === currentKey ? { current: true } : {}),
      ...(visibilityOf(meta) === "public" ? {} : { locked: true }),
      ...(meta.avatar ? { avatar: meta.avatar } : {}),
    })),
  ];
}

export interface ShellTab {
  href: string;
  label: string;
  icon: IconName;
  current?: boolean;
  count?: number;
}

/** The repository shape the chrome needs; a full API answer is assignable to it. */
export interface ChromeRepo {
  full_name: string;
  name: string;
  default_branch?: string;
  permissions?: { admin?: boolean; push?: boolean };
}

export function repoContext(repo: ChromeRepo, avatar?: string): ShellContext {
  const owner = repo.full_name.split("/")[0] ?? repo.name;
  return {
    icon: "repo",
    owner,
    leaf: repo.name,
    href: `/${repo.full_name}`,
    ...(avatar ? { avatar } : {}),
  };
}

/**
 * The repository's tabs, with the one for this path marked. One derivation, so a page
 * cannot disagree with the header about where the reader is.
 */
export function repoTabs(repo: ChromeRepo, path: string): ShellTab[] {
  const base = `/${repo.full_name}`;
  const rest = path.startsWith(base) ? path.slice(base.length) : "";
  const area = (prefix: string) => rest === prefix || rest.startsWith(`${prefix}/`);
  const section = (name: string) => rest === `/${name}` || rest.startsWith(`/${name}/`);

  let active: string;
  if (area("/issues") || area("/labels") || area("/milestones")) active = "issues";
  else if (area("/pulls") || area("/pull")) active = "pulls";
  else if (area("/commits") || area("/commit") || area("/compare")) active = "commits";
  else if (area("/branches")) active = "branches";
  else if (area("/tags")) active = "tags";
  else if (area("/releases")) active = "releases";
  else if (area("/runs") || area("/actions")) active = "runs";
  else if (area("/projects")) active = "projects";
  else if (area("/settings")) active = "settings";
  else active = "code";

  const tab = (name: string, href: string, label: string, icon: IconName): ShellTab => ({
    href,
    label,
    icon,
    current: active === name,
  });

  return [
    tab("code", base, "Code", "code"),
    tab("issues", `${base}/issues`, "Issues", "issue"),
    tab("pulls", `${base}/pulls`, "Pull requests", "pull"),
    tab("commits", `${base}/commits/${repo.default_branch || "main"}`, "Commits", "commit"),
    tab("branches", `${base}/branches`, "Branches", "branch"),
    tab("tags", `${base}/tags`, "Tags", "tag"),
    tab("releases", `${base}/releases`, "Releases", "book"),
    tab("projects", `${base}/projects`, "Projects", "grid"),
    tab("runs", `${base}/runs`, "Actions", "play"),
    // Settings is administration: the tab follows the permission, not the URL.
    ...(repo.permissions?.admin ? [tab("settings", `${base}/settings`, "Settings", "gear")] : []),
  ];
}

/**
 * Top-level paths that own their first segment, so `/users/alice` is not the repository
 * `users/alice`. A repository may not be created under one of these names.
 */
export const RESERVED_OWNERS = new Set([
  "admin",
  "assets",
  "avatars",
  "docs",
  "explore",
  "groups",
  "healthz",
  "issues",
  "login",
  "logout",
  "new",
  "notifications",
  "pulls",
  "search",
  "security",
  "settings",
  "status",
  "terms",
  "users",
]);
