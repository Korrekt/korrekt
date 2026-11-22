import type { IconName } from "./icons";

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

export function repoContext(repo: ChromeRepo): ShellContext {
  const owner = repo.full_name.split("/")[0] ?? repo.name;
  return { icon: "repo", owner, leaf: repo.name, href: `/${repo.full_name}` };
}

/**
 * The repository's tabs, with the one for this path marked. One derivation, so a page
 * cannot disagree with the header about where the reader is.
 */
export function repoTabs(repo: ChromeRepo, path: string): ShellTab[] {
  const base = `/${repo.full_name}`;
  const rest = path.startsWith(base) ? path.slice(base.length) : "";
  const area = (prefix: string) => rest === prefix || rest.startsWith(`${prefix}/`);
  const section = (name: string) =>
    rest === `/${name}` || rest.startsWith(`/${name}/`);

  let active: string;
  if (area("/issues") || area("/labels") || area("/milestones")) active = "issues";
  else if (area("/pulls") || area("/pull")) active = "pulls";
  else if (area("/commits") || area("/commit") || area("/compare")) active = "commits";
  else if (area("/branches")) active = "branches";
  else if (area("/tags")) active = "tags";
  else if (area("/releases")) active = "releases";
  else if (area("/runs") || area("/actions")) active = "runs";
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
