import type { Child } from "hono/jsx";

import { renderMarkdown } from "../lib/markdown";
import { Icon, type IconName } from "./icons";

/**
 * The footer is the one place a person looks for the things that are not part of the
 * product: what this instance is, and where to complain about it. Centred and quiet, in
 * the shape GitHub uses, because a footer that looks like navigation is a footer people
 * click by mistake.
 */
export function SiteFooter(props: { docsUrl?: string; contactUrl?: string }) {
  const links: Array<{ label: string; href: string; external?: boolean }> = [
    { label: "Terms", href: "/terms" },
    { label: "Security", href: "/security" },
    { label: "Status", href: "/status" },
    {
      label: "Docs",
      href: props.docsUrl ?? "/docs",
    },
    {
      label: "Contact",
      href: props.contactUrl ?? "https://github.com/Korrekt/korrekt/issues",
      external: true,
    },
  ];

  return (
    <footer class="foot">
      <nav class="foot__inner" aria-label="Site">
        <a class="footer-brand" href="https://gitkorrekt.com" rel="noreferrer">
          Korrekt
        </a>
        {links.map((link) => (
          <a href={link.href} {...(link.external ? { rel: "noreferrer" } : {})}>
            {link.label}
          </a>
        ))}
      </nav>
    </footer>
  );
}

/** What an operator is obliged to publish, said plainly and kept short. */
export function TermsPage() {
  return (
    <>
      <PageHeader
        title="Terms"
        description="What running this instance means, in plain words."
      />
      <div class="markdown-body prose-page">
        <p>
          Korrekt is free software, provided as it is. There is no warranty, and no promise
          that a repository, an issue or a build survives anything. Keep your own backups:
          the operations runbook describes how.
        </p>
        <p>
          The person who runs this instance decides who may read what, and may remove
          content or accounts. That operator's terms apply to this instance; this page only
          describes the software.
        </p>
        <p>
          Content you create stays yours. The software claims no licence over it, and the
          data stays on the operator's own storage.
        </p>
      </div>
    </>
  );
}

/** How to report a vulnerability, and what is in scope. */
export function SecurityPage(props: { contactUrl: string }) {
  return (
    <>
      <PageHeader
        title="Security"
        description="How to report a problem, and what Korrekt does about it."
      />
      <div class="markdown-body prose-page">
        <p>
          Report a vulnerability privately rather than in a public issue —{" "}
          <a href={props.contactUrl}>this is where reports go</a>. Include the version, the
          request that reproduces it, and what you expected instead.
        </p>
        <p>In scope, because these are the paths that decide who may do what:</p>
        <ul>
          <li>Hook signature verification and the authorization decision it feeds.</li>
          <li>Token minting, session cookies and the revocation list.</li>
          <li>Access evaluation for repositories, teams and groups.</li>
          <li>Rendered user content: markdown, avatars, and uploaded files.</li>
        </ul>
        <p>
          Out of scope: a Git implementation of our own (there is none — Enroute serves
          Git), and anything that requires an already-compromised host.
        </p>
      </div>
    </>
  );
}

/**
 * A public status page. It answers the two questions a visitor has — is the app up, can
 * it reach the Git storage — and nothing else: no versions, no counts, no internals.
 */
export function StatusPage(props: {
  ready: boolean;
  gitReady: boolean;
  detail: string | null;
}) {
  const row = (label: string, ok: boolean, note?: string | null) => (
    <li class="list__row">
      <span
        class={`state ${ok ? "state--open" : "state--fail"} state__icon`}
        aria-hidden="true"
      >
        <Icon name={ok ? "open" : "x"} size={20} />
      </span>
      <div class="list__main">
        <div class="list__title">{label}</div>
        <div class="list__meta">
          <span>{ok ? "Operational" : "Degraded"}</span>
          {note ? <span class="mono">{note}</span> : null}
        </div>
      </div>
    </li>
  );

  return (
    <>
      <PageHeader
        title="Status"
        description="Whether this instance can serve pages and reach the Git storage."
      />
      <section class="card">
        <ul class="list">
          {row("Web application", true)}
          {row("Git storage", props.gitReady, props.detail)}
        </ul>
      </section>
      <p class="muted row-gap">
        {props.ready
          ? "Everything this instance depends on answers."
          : "Something this instance depends on is not answering; an operator should look at /readyz."}
      </p>
    </>
  );
}

export interface RepoSummary {
  full_name: string;
  name: string;
  description?: string | null;
  private?: boolean;
  default_branch?: string;
  updated_at?: string;
  pushed_at?: string;
  archived?: boolean;
  clone_url?: string;
  created_at?: string;
  stargazers_count?: number;
  homepage?: string | null;
  topics?: string[];
  viewer_starred?: boolean;
  viewer_watching?: boolean;
  permissions?: { admin?: boolean; push?: boolean; pull?: boolean };
}

/**
 * The avatar is an image, not a letter bubble: an uploaded face has to appear everywhere
 * the person does. `version` is the content hash, so a new upload is a new URL; without
 * one the server's short cache keeps the window small.
 */
export function Avatar(props: { login: string; size?: number; version?: string }) {
  const size = props.size ?? 24;
  // The framework names the four sizes; the inline pair stays because callers pass any
  // height, and the class lets a rule target the named size without measuring the style.
  const named =
    size === 24 ? " avatar--sm" : size === 56 ? " avatar--lg" : size === 220 ? " avatar--xl" : "";
  return (
    <img
      class={`avatar${named}`}
      src={`/avatars/${encodeURIComponent(props.login)}${props.version ? `?v=${props.version}` : ""}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      style={`width:${size}px;height:${size}px`}
    />
  );
}

/**
 * A label's colour, as the two properties `.lbl` reads. A repository picks its own hue, so
 * it cannot be one of the framework's five presets — and the tint and the ink have to be
 * derived from it rather than used raw: `#ffd166` as text on white is unreadable, and a
 * colour that reads on paper does not read in dusk. Mixing against the theme's own ink and
 * surface makes both safe in either theme, with no second palette in the product.
 */
export function labelStyle(color?: string): string | undefined {
  if (!color) return undefined;
  const hex = color.startsWith("#") ? color : `#${color}`;
  return [
    `--lbl-color: color-mix(in oklab, ${hex} 72%, var(--ink))`,
    `--lbl-wash: color-mix(in oklab, ${hex} 16%, var(--surface))`,
  ].join("; ");
}

/**
 * A timestamp the way a person reads it: "3 hours ago", with the exact moment in the
 * `title` and in `datetime` for anything that needs to parse it.
 */
export function RelativeTime(props: { value?: string | number }) {
  if (props.value === undefined || props.value === null) return <span>—</span>;
  const date = new Date(props.value);
  if (Number.isNaN(date.getTime())) return <span>—</span>;

  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  const ahead = seconds < 0;
  const elapsed = Math.abs(seconds);

  let label: string;
  if (elapsed < 45) {
    label = "just now";
  } else if (elapsed < 3600) {
    const minutes = Math.round(elapsed / 60);
    label = `${ahead ? "in " : ""}${minutes} minute${minutes === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
  } else if (elapsed < 86_400) {
    const hours = Math.round(elapsed / 3600);
    label = `${ahead ? "in " : ""}${hours} hour${hours === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
  } else if (elapsed < 15 * 86_400) {
    const days = Math.round(elapsed / 86_400);
    label = `${ahead ? "in " : ""}${days} day${days === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
  } else {
    label = date.toISOString().slice(0, 10);
  }

  return (
    <time datetime={date.toISOString()} title={date.toISOString()}>
      {label}
    </time>
  );
}

/** A job or run took this long. Seconds below a minute; `—` when it never finished. */
export function Duration(props: { from?: string | null; to?: string | null }) {
  if (!props.from) return <span class="duration">—</span>;
  const start = new Date(props.from).getTime();
  const end = props.to ? new Date(props.to).getTime() : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return <span>—</span>;
  const seconds = Math.round((end - start) / 1000);
  const label =
    seconds < 60
      ? `${seconds}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
        : `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
  return <span class="duration">{props.to ? label : `${label} so far`}</span>;
}

export function Markdown(props: { source: string; demote?: boolean }) {
  const html = renderMarkdown(props.source);
  return (
    <div
      class="markdown-body"
      // A README sits under a page heading; its own `#` must not become a second h1
      // beside the repository's name.
      dangerouslySetInnerHTML={{ __html: props.demote ? shiftHeadings(html) : html }}
    />
  );
}

/** Move every heading in rendered user Markdown down one level, leaving h6 alone. */
function shiftHeadings(html: string): string {
  return html.replace(
    /<(\/?)(h[1-5])\b/g,
    (_match, close: string, tag: string) => `<${close}h${Number(tag.slice(1)) + 1}`,
  );
}

export function Empty(props: { children: Child }) {
  return <div class="empty">{props.children}</div>;
}

export type DiffLineKind = "context" | "add" | "del" | "hunk" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  /** Absent on the side that does not have the line: an addition has no old number. */
  oldNumber?: number;
  newNumber?: number;
  content: string;
}

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
  lines: DiffLine[];
}

/**
 * Lines a patch carries before its first hunk that only describe the change (mode, index,
 * rename). They are the `.diffhead`'s business, not rows a reader scrolls past.
 */
const DIFF_HEADER_META =
  /^(index |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/;

/** `@@ -1,2 +1,2 @@`, with the section heading (`@@ … @@ fn name`) allowed after it. */
const DIFF_HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function headerPath(value: string, generated: "a/" | "b/"): string | undefined {
  // git appends a tab and a timestamp to the name; the name itself may contain spaces.
  const name = value.split("\t")[0] ?? "";
  if (name === "/dev/null") return undefined;
  return name.startsWith(generated) ? name.slice(generated.length) : name;
}

/** The path in `diff --git a/x b/x`, for a binary change that has no `---`/`+++` lines. */
function gitHeaderPath(line: string): string | undefined {
  const rest = line.slice("diff --git ".length);
  const at = rest.lastIndexOf(" b/");
  return at === -1 ? undefined : rest.slice(at + 3);
}

function readDiffFile(block: string[]): DiffFile {
  const file: DiffFile = { path: "", additions: 0, deletions: 0, binary: false, lines: [] };
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let oldNumber = 0;
  let newNumber = 0;
  let inHunk = false;

  for (const line of block) {
    const hunk = DIFF_HUNK.exec(line);
    if (hunk) {
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      inHunk = true;
      // The header is text the reader can see in the patch; it just carries no line.
      file.lines.push({ kind: "hunk", content: line });
      continue;
    }

    if (!inHunk) {
      if (line.startsWith("--- ")) {
        oldPath = headerPath(line.slice(4), "a/");
        continue;
      }
      if (line.startsWith("+++ ")) {
        newPath = headerPath(line.slice(4), "b/");
        continue;
      }
      if (line.startsWith("diff --git ")) continue;
      if (line.startsWith("Binary files ")) {
        // No hunk follows a binary file; this marker is the whole of what can be shown.
        file.binary = true;
        file.lines.push({ kind: "meta", content: line });
        continue;
      }
      if (DIFF_HEADER_META.test(line) || line === "") continue;
      // Something this parser does not model. Printing it is the honest answer: the
      // caller sent it, and a silent drop would be a lie about the diff.
      file.lines.push({ kind: "meta", content: line });
      continue;
    }

    if (line.startsWith("\\")) {
      // `\ No newline at end of file` annotates the line above; it is not a line itself.
      file.lines.push({ kind: "meta", content: line });
    } else if (line.startsWith("+")) {
      file.additions++;
      file.lines.push({ kind: "add", newNumber, content: line.slice(1) });
      newNumber++;
    } else if (line.startsWith("-")) {
      file.deletions++;
      file.lines.push({ kind: "del", oldNumber, content: line.slice(1) });
      oldNumber++;
    } else if (line.startsWith(" ")) {
      file.lines.push({ kind: "context", oldNumber, newNumber, content: line.slice(1) });
      oldNumber++;
      newNumber++;
    } else {
      file.lines.push({ kind: "meta", content: line });
    }
  }

  file.path = newPath ?? oldPath ?? gitHeaderPath(block[0] ?? "") ?? "";
  return file;
}

/**
 * Split a unified patch into files and their lines, for the framework's `.diff` grid.
 *
 * The patch is the one string the API already returned, so this reads it rather than
 * asking for a second representation (D7). Numbers are carried per side because a removed
 * line has no new number and an added one has no old number — printing either would put
 * a line number beside text that never had it.
 */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const lines = text.split("\n");
  // A patch ends in a newline. The empty string after it is the end of the text, not a
  // line of the file, and must not become a phantom row.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const files: DiffFile[] = [];
  let block: string[] = [];
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (block.length > 0) files.push(readDiffFile(block));
      block = [line];
    } else if (block.length === 0) {
      if (line !== "") block = [line];
    } else {
      block.push(line);
    }
  }
  if (block.length > 0) files.push(readDiffFile(block));
  return files;
}

/** The hunk and line rows of one file: one `.diffline` per line of the patch. */
export function DiffLines(props: { lines: DiffLine[] }) {
  return (
    <div class="diff">
      {props.lines.map((line) => {
        const tone =
          line.kind === "add"
            ? " diffline--add"
            : line.kind === "del"
              ? " diffline--del"
              : "";
        // A hunk header names the range the rows after it cover, so it is drawn as a band
        // across the diff rather than as a row indented past two empty number columns.
        if (line.kind === "hunk") {
          return (
            <div class="diffhead">
              <code>{line.content}</code>
            </div>
          );
        }
        // A header line is not code; muting it keeps the tint meaning "this line changed".
        const neutral = line.kind === "meta" ? "muted" : undefined;
        return (
          <div class={`diffline${tone}`}>
            <span>{line.oldNumber ?? ""}</span>
            <span>{line.newNumber ?? ""}</span>
            <code class={neutral}>{line.content}</code>
          </div>
        );
      })}
    </div>
  );
}

/** One changed file: the head the reader scans for, then its lines. */
export function DiffFileView(props: {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  /** A status word, where the caller has one; the files page records each file's status. */
  status?: string;
  /** What to say when there is nothing to draw — a binary file, or a patch left out. */
  empty?: string;
}) {
  return (
    <section>
      <div class="diffhead">
        {props.status ? (
          <span class={`status ${props.status}`}>{props.status}</span>
        ) : (
          <Icon name="file" size={14} />
        )}
        <code>{props.path}</code>
        <span class="cluster">
          <span class="diff-add">+{props.additions}</span>{" "}
          <span class="diff-del">−{props.deletions}</span>
        </span>
      </div>
      {props.lines.length > 0 ? (
        <DiffLines lines={props.lines} />
      ) : (
        <p class="notice muted">{props.empty ?? "No text change in this file."}</p>
      )}
    </section>
  );
}

/** Every file in a patch, in patch order. An empty patch is said, not left blank. */
export function DiffView(props: { text?: string; empty?: string; emptyFile?: string }) {
  const files = parseUnifiedDiff(props.text ?? "");
  if (files.length === 0) {
    return (
      <p class="notice muted">
        {props.empty ?? "This diff is empty: nothing changed, or it could not be read."}
      </p>
    );
  }
  return (
    <>
      {files.map((file) => (
        <DiffFileView
          path={file.path}
          additions={file.additions}
          deletions={file.deletions}
          lines={file.lines}
          empty={props.emptyFile}
        />
      ))}
    </>
  );
}

/**
 * The head every page gets, in the framework's shape: a title at the display size, a lede
 * under it, and the page's actions on the right edge. Pages never set their own margins —
 * the head owns its rhythm, so two pages cannot drift apart.
 */
export function PageHeader(props: {
  title: string;
  description?: string;
  actions?: Child;
}) {
  return (
    <div class="page__head">
      <div>
        <h1 class="crumbs crumbs--lg">
          <span>{props.title}</span>
        </h1>
        {props.description ? <p class="lede row-gap">{props.description}</p> : null}
      </div>
      {props.actions ? <div class="cluster">{props.actions}</div> : null}
    </div>
  );
}

/** Both renderings of one page; CSS shows the one the browser asked for. */
export function ViewPanels(props: { page: Child; console: Child }) {
  return (
    <>
      <div data-view-panel="page">{props.page}</div>
      <div data-view-panel="console">{props.console}</div>
    </>
  );
}

/**
 * Page vs Console. It changes how the current page is drawn, never where you are, so the
 * choice lives in localStorage and the switch is a pair of buttons rather than links.
 */
export function ViewSwitch() {
  return (
    <div class="view-switch" role="group" aria-label="View">
      <button type="button" data-view-choice="page" aria-current="page">
        Page
      </button>
      <button type="button" data-view-choice="console">
        Console
      </button>
    </div>
  );
}

/**
 * One card of settings: a titled head, then the body. Every settings surface is a stack
 * of these, because a section that is not a card has no boundary and the page turns into
 * a column of labels.
 */
export function SettingsCard(props: {
  title: string;
  id?: string;
  actions?: Child;
  children: Child;
}) {
  return (
    <section class="card" id={props.id}>
      <div class="card__head">
        <h2 class="card__title">{props.title}</h2>
        {props.actions ? <div class="cluster">{props.actions}</div> : null}
      </div>
      <div class="card__body">{props.children}</div>
    </section>
  );
}

/**
 * A page whose only content is one form. The head names it; the card holds the fields, so
 * a creation form is the same object as a settings form rather than a login card that
 * happens to be on a signed-in page.
 */
export function FormPage(props: {
  title: string;
  description?: string;
  actions?: Child;
  children: Child;
}) {
  return (
    <>
      <PageHeader title={props.title} description={props.description} actions={props.actions} />
      <section class="card form-page">
        <div class="card__body">{props.children}</div>
      </section>
    </>
  );
}

/**
 * A confirmation after a redirect. `role="status"` is announced without stealing focus,
 * which is the right behaviour for "saved" and the wrong one for an error the person
 * must act on.
 */
export function StatusMessage(props: { tone?: "brand" | "fail"; children: Child }) {
  return (
    <div
      class={props.tone === "fail" ? "notice notice--fail" : "notice notice--brand"}
      role="status"
    >
      {props.children}
    </div>
  );
}

/**
 * The one page that may use red as a fill. A destructive row stays quiet and names what
 * it removes; this page states the consequence, what survives, and the single action that
 * makes it true. The POST is the only route that mutates.
 */
export function ConfirmPage(props: {
  title: string;
  description?: string;
  /** A short fact beside the permanent badge, e.g. "Member since March". */
  meta?: string;
  consequence: Child;
  /** The things the action does not destroy. Rendered as check-marked rows. */
  stays?: Child;
  action: string;
  submit: string;
  cancelHref: string;
  cancelLabel: string;
  fields?: Array<[string, string]>;
  note?: string;
}) {
  const confirmTitle = props.title.startsWith("Remove ")
    ? "Confirm removal"
    : props.title.startsWith("Delete ")
      ? "Confirm deletion"
      : props.title.startsWith("Stop ")
        ? "Confirm stop"
        : props.title.startsWith("Sign out")
          ? "Confirm sign-out"
          : props.title.startsWith("Un-revoke")
            ? "Confirm un-revoke"
            : props.title;
  return (
    <>
      <PageHeader title={props.title} description={props.description} />
      <section class="confirm">
        <div class="confirm__head">
          <span class="pill pill--fail">Permanent</span>
          {props.meta ? <span class="muted small">{props.meta}</span> : null}
        </div>
        <div class="confirm__body">
          <h2 class="confirm__title">{confirmTitle}</h2>
          <p class="confirm__consequence">{props.consequence}</p>
          {props.stays ? (
            <div class="confirm__stays">
              <h3>What stays</h3>
              {props.stays}
            </div>
          ) : null}
          <form method="post" action={props.action} class="confirm__actions">
            {(props.fields ?? []).map(([name, value]) => (
              <input type="hidden" name={name} value={value} />
            ))}
            <button class="btn btn--danger" type="submit">
              {props.submit}
            </button>
            <a class="btn btn--quiet" href={props.cancelHref}>
              {props.cancelLabel}
            </a>
            {props.note ? <span class="confirm__note">{props.note}</span> : null}
          </form>
        </div>
      </section>
    </>
  );
}

export interface SettingsNavItem {
  label: string;
  href: string;
  key: string;
}

export function SettingsLayout(props: {
  title: string;
  description?: string;
  active: string;
  items: SettingsNavItem[];
  heading?: string;
  children: Child;
}) {
  // The rail's title names the place ("Settings"); the page names the thing being set
  // ("Access tokens"). A page whose head repeats the rail's title tells you nothing.
  const heading =
    props.heading ?? props.items.find((item) => item.key === props.active)?.label ?? props.title;
  return (
    <>
      <div class="desk desk--filters">
        <aside class="rail">
          <div class="rail__group">
            <h2 class="rail__title">{props.title}</h2>
            {props.items.map((item) => (
              <a
                class="rail__item"
                href={item.href}
                aria-current={item.key === props.active ? "page" : undefined}
              >
                {item.label}
              </a>
            ))}
          </div>
        </aside>
        <div class="desk__main">
          <div class="page__head page__head--rule">
            <div>
              <h1 class="crumbs">{heading}</h1>
              {props.description ? <p class="lede row-gap">{props.description}</p> : null}
            </div>
          </div>
          <div class="settings-body">{props.children}</div>
        </div>
      </div>
    </>
  );
}

export const SETTINGS_NAV: SettingsNavItem[] = [
  { key: "profile", label: "Profile", href: "/settings/profile" },
  { key: "appearance", label: "Appearance", href: "/settings/appearance" },
  { key: "emails", label: "Emails", href: "/settings/emails" },
  { key: "security", label: "Security", href: "/settings/security" },
  { key: "sessions", label: "Sessions", href: "/settings/sessions" },
  { key: "notifications", label: "Notifications", href: "/settings/notifications" },
  { key: "tokens", label: "Access tokens", href: "/settings/tokens" },
];

export interface ProfileUser {
  login: string;
  name?: string;
  bio?: string;
  location?: string;
  blog?: string;
  pronouns?: string;
}

export function ProfilePage(props: {
  user: ProfileUser;
  repos: RepoSummary[];
  viewer: string | null;
  stats: {
    repositories: number;
    openIssues: number;
    openPulls: number;
    followers?: number;
    following?: number;
  };
  /** Whether the viewer follows this person, and whether following is possible at all. */
  following?: boolean;
  readme?: string | null;
}) {
  const isSelf = props.viewer === props.user.login;
  const name = props.user.name || props.user.login;

  return (
    <div class="profile">
      {/* Who this is stays in a column of its own, so what they have done keeps two
          thirds of the width and the identity stays in view while it is read. */}
      <aside class="profile__who">
        <Avatar login={props.user.login} size={220} />
        <div class="profile__names">
          <h1 class="profile__name">{name}</h1>
          <p class="profile__handle">
            @{props.user.login}
            {props.user.pronouns ? ` · ${props.user.pronouns}` : ""}
          </p>
        </div>
        {props.user.bio ? <p class="profile__bio">{props.user.bio}</p> : null}

        {isSelf || props.viewer ? (
          <div class="cluster row-gap">
            {isSelf ? (
              <a class="btn btn--sm" href="/settings/profile">
                Edit profile
              </a>
            ) : (
              <form method="post" action={`/users/${props.user.login}/follow`}>
                <input
                  type="hidden"
                  name="action"
                  value={props.following ? "unfollow" : "follow"}
                />
                <button class="btn btn--sm" type="submit">
                  {props.following ? "Unfollow" : "Follow"}
                </button>
              </form>
            )}
          </div>
        ) : null}

        <ul class="profile__facts">
          {props.user.location ? (
            <li>
              <Icon name="home" size={18} />
              <span>{props.user.location}</span>
            </li>
          ) : null}
          {props.user.blog ? (
            <li>
              <Icon name="external" size={18} />
              <a href={props.user.blog} rel="nofollow me noopener">
                {props.user.blog.replace(/^https?:\/\//, "")}
              </a>
            </li>
          ) : null}
          <li>
            <Icon name="book" size={18} />
            <span>
              {props.stats.repositories}{" "}
              {props.stats.repositories === 1 ? "repository" : "repositories"}
            </span>
          </li>
          <li>
            <Icon name="issue" size={18} />
            <span>
              {props.stats.openIssues} open{" "}
              {props.stats.openIssues === 1 ? "issue" : "issues"}
            </span>
          </li>
          <li>
            <Icon name="pull" size={18} />
            <span>
              {props.stats.openPulls} open{" "}
              {props.stats.openPulls === 1 ? "pull request" : "pull requests"}
            </span>
          </li>
          <li>
            <Icon name="people" size={18} />
            <span>
              <strong>{props.stats.followers ?? 0}</strong>{" "}
              {(props.stats.followers ?? 0) === 1 ? "follower" : "followers"} ·{" "}
              <strong>{props.stats.following ?? 0}</strong> following
            </span>
          </li>
        </ul>
      </aside>

      <div class="profile__main">
        {props.readme ? (
          <section class="card">
            <div class="card__head">
              <span class="card__title">
                {props.user.login}/{props.user.login} · README.md
              </span>
            </div>
            <div class="card__body">
              <div class="prose">
                <Markdown source={props.readme} />
              </div>
            </div>
          </section>
        ) : null}

        <section class="card">
          <div class="card__head">
            <h2 class="card__title">Repositories</h2>
            <div class="cluster">
              <span class="pill pill--plain">{props.stats.repositories}</span>
            </div>
          </div>
          {props.repos.length === 0 ? (
            <div class="card__body">
              <Empty>No repositories yet.</Empty>
            </div>
          ) : (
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
                    {repo.description ? (
                      <div class="list__meta">{repo.description}</div>
                    ) : null}
                    {repo.topics && repo.topics.length > 0 ? (
                      <div class="list__meta">
                        {repo.topics.map((topic) => (
                          <a
                            class="tag tag--plain"
                            href={`/search?q=${encodeURIComponent(`topic:${topic}`)}&type=repositories`}
                          >
                            {topic}
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div class="list__end">
                    <span class={repo.private ? "pill pill--draft" : "pill pill--open"}>
                      {repo.private ? "Private" : "Public"}
                    </span>
                    <span class="muted small">
                      Updated <RelativeTime value={repo.pushed_at ?? repo.updated_at} />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

export function SettingsProfilePage(props: {
  user: ProfileUser;
  saved: boolean;
  avatar?: { version: string; updatedAt: number } | undefined;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="How you appear across this installation."
      active="profile"
      items={SETTINGS_NAV}
    >
      {props.saved ? <StatusMessage>Profile saved.</StatusMessage> : null}

      <SettingsCard title="Avatar">
        <div class="cluster avatar-settings">
          <Avatar login={props.user.login} size={72} version={props.avatar?.version} />
          <form
            method="post"
            action="/settings/avatar"
            enctype="multipart/form-data"
            class="stack"
          >
            <label class="field">
              <span class="field__label">New avatar</span>
              <input
                class="input"
                type="file"
                name="avatar"
                accept="image/png,image/jpeg,image/webp"
                required
              />
              <span class="field__hint">
                PNG, JPEG or WebP, up to 1 MiB. The type is read from the bytes, and SVG is
                refused: an SVG served from this origin can run script.
              </span>
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Upload avatar
              </button>
            </div>
          </form>
        </div>
      </SettingsCard>

      <SettingsCard title="Profile">
        <form method="post" action="/settings/profile" class="form">
          <label class="field">
            <span class="field__label">Display name</span>
            <input
              class="input"
              name="displayName"
              value={props.user.name ?? ""}
              maxlength={80}
            />
          </label>
          <label class="field">
            <span class="field__label">Bio</span>
            <textarea class="input" name="bio" rows={4} maxlength={2000}>
              {props.user.bio ?? ""}
            </textarea>
            <span class="field__hint">Shown on your profile, under your name.</span>
          </label>
          <label class="field">
            <span class="field__label">Pronouns</span>
            <input
              class="input"
              name="pronouns"
              value={props.user.pronouns ?? ""}
              maxlength={40}
            />
          </label>
          <label class="field">
            <span class="field__label">Location</span>
            <input
              class="input"
              name="location"
              value={props.user.location ?? ""}
              maxlength={120}
            />
          </label>
          <label class="field">
            <span class="field__label">Website</span>
            <input
              class="input"
              name="website"
              type="url"
              value={props.user.blog ?? ""}
              placeholder="https://example.com"
              maxlength={200}
            />
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save profile
            </button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="Preview">
        <div class="profile-card">
          <Avatar login={props.user.login} size={64} />
          <strong>{props.user.name || props.user.login}</strong>
          <span class="muted">@{props.user.login}</span>
          {props.user.bio ? <p>{props.user.bio}</p> : null}
        </div>
      </SettingsCard>

      {props.avatar ? (
        <SettingsCard title="Remove avatar">
          <p class="muted">
            Your avatar goes back to the generated mark for your handle. Uploads are stored
            separately, so removing one keeps your profile fields.
          </p>
          <div class="form__actions row-gap">
            <a class="btn" href="/settings/avatar/delete">
              Remove avatar…
            </a>
          </div>
        </SettingsCard>
      ) : null}
    </SettingsLayout>
  );
}

export function AppearancePage(props: {
  theme: "system" | "light" | "dusk";
  saved: boolean;
  density?: "dense" | "comfortable";
}) {
  const density = props.density ?? "dense";
  const option = (value: "system" | "light" | "dusk", label: string, detail: string) => (
    <label class="check-row">
      <input type="radio" name="theme" value={value} checked={props.theme === value} />
      <span>
        <b>{label}</b> — {detail}
      </span>
    </label>
  );
  const densityOption = (value: "dense" | "comfortable", label: string, detail: string) => (
    <label class="check-row">
      <input type="radio" name="density" value={value} checked={density === value} />
      <span>
        <b>{label}</b> — {detail}
      </span>
    </label>
  );

  return (
    <SettingsLayout
      title="Settings"
      description="How Korrekt looks on this browser."
      active="appearance"
      items={SETTINGS_NAV}
    >
      {props.saved ? <StatusMessage>Appearance saved.</StatusMessage> : null}
      <SettingsCard title="Theme">
        <form method="post" action="/settings/appearance" class="form">
          <fieldset class="field field--group">
            <legend class="visually-hidden">Theme</legend>
            {option("system", "System", "Follow the operating system setting.")}
            {option("light", "Light", "White field, black chrome.")}
            {option("dusk", "Dusk", "The dark field, with the same black chrome.")}
            <p class="field__hint">
              The switch in the header flips between light and dusk on any page. Choose
              System when you would rather Korrekt followed your operating system again.
            </p>
          </fieldset>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save appearance
            </button>
          </div>
        </form>
      </SettingsCard>

      {/* Density is its own preference and its own cookie (0033), so it is its own card:
          two forms with two actions inside one card read as one form. */}
      <SettingsCard title="Row density">
        <form method="post" action="/settings/density" class="form">
          <fieldset class="field field--group">
            <legend class="visually-hidden">Row density</legend>
            {densityOption("dense", "Dense", "36px rows, for scanning")}
            {densityOption("comfortable", "Comfortable", "44px rows, for reading")}
            <p class="field__hint">
              Dense fits more on the screen; comfortable is easier to read. The console view
              keeps dense rows either way.
            </p>
          </fieldset>
          <input type="hidden" name="next" value="/settings/appearance" />
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Save density
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}

/**
 * "New issue" from anywhere. An issue only exists inside a repository, so the honest thing
 * to do is ask which one — listed only where the viewer may actually open it.
 */
export function PickIssueRepoPage(props: {
  repos: Array<{ full_name: string; private?: boolean }>;
  archived: number;
}) {
  return (
    <>
      <PageHeader
        title="New issue"
        description="Pick the repository the issue belongs to. You can open one wherever you can push."
      />
      {props.repos.length === 0 ? (
        <Empty>
          <p>There is nowhere to open an issue yet.</p>
          <p class="muted">
            Create a repository first, or ask a group administrator for write access to one.
          </p>
        </Empty>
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
                    <a href={`/${repo.full_name}/issues/new`}>{repo.full_name}</a>
                  </div>
                </div>
                <div class="list__end">
                  <span class={repo.private ? "pill pill--draft" : "pill pill--open"}>
                    {repo.private ? "Private" : "Public"}
                  </span>
                  <a class="btn btn--sm" href={`/${repo.full_name}/issues/new`}>
                    New issue
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {props.archived > 0 ? (
        <p class="muted">
          {props.archived} archived {props.archived === 1 ? "repository is" : "repositories are"} left
          out: an archived repository is read-only.
        </p>
      ) : null}
    </>
  );
}

/** Creating a group is one form on its own page, reachable from the header menu. */
export function NewGroupPage(props: { canCreate: boolean; login: string | null }) {
  return (
    <>
      <PageHeader
        title="New group"
        description="A group owns repositories and teams. There are no sub-groups: one level, always."
      />
      {props.canCreate ? (
        <section class="card">
          <div class="card__body">
            <form method="post" action="/groups" class="form">
              <label class="field">
                <span class="field__label">Group key</span>
                <input
                  class="input input--narrow mono"
                  name="key"
                  required
                  placeholder="acme"
                  pattern="[a-z0-9][a-z0-9._\-]*"
                  aria-describedby="group-key-hint"
                />
                <span class="field__hint" id="group-key-hint">
                  One path segment, and it becomes the owner in every clone URL: lowercase
                  letters, digits, dots and dashes.
                </span>
              </label>
              <label class="field">
                <span class="field__label">Display name</span>
                <input class="input" name="name" placeholder="Acme" />
              </label>
              <label class="field">
                <span class="field__label">Description</span>
                <input class="input" name="description" placeholder="What this group works on" />
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Create group
                </button>
              </div>
            </form>
          </div>
        </section>
      ) : (
        <Empty>
          <p>Creating a group needs administrator access on this installation.</p>
          <p class="muted">
            {props.login
              ? "Ask an administrator to create it, or to give you the group's write claim."
              : "Sign in with an account that has it."}
          </p>
        </Empty>
      )}
    </>
  );
}

export interface GroupSummary {
  login: string;
  name: string;
  description: string;
  /** Content hash of the uploaded avatar; bumped, so a new image is a new URL. */
  avatar?: string;
}

export interface TeamSummary {
  slug: string;
  name: string;
  description: string;
  members: string[];
  maintainers: string[];
  /** Present on the API's team document; the team page passes grants separately. */
  repositories?: Array<{ repo: string; permission: string }>;
}

export function GroupsPage(props: { groups: GroupSummary[]; canCreate: boolean }) {
  return (
    <>
      <PageHeader
        title="Groups"
        description="A group owns repositories and teams. There are no sub-groups: one level, always."
        actions={
          props.canCreate ? (
            <a class="btn btn--primary" href="/groups/new">
              New group
            </a>
          ) : null
        }
      />
      {props.groups.length === 0 ? (
        <Empty>No groups yet. A group appears once it owns a repository.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.groups.map((group) => (
              <li class="list__row">
                <Avatar login={group.login} size={32} version={group.avatar} />
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/groups/${group.login}`}>{group.name || group.login}</a>
                  </div>
                  <div class="list__meta">
                    <span>@{group.login}</span>
                    {group.description ? <span>{group.description}</span> : null}
                  </div>
                </div>
                <div class="list__end">
                  <a class="btn btn--sm" href={`/groups/${group.login}/teams`}>
                    Teams
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function GroupPage(props: {
  group: GroupSummary;
  teams: TeamSummary[];
  repos: RepoSummary[];
  canAdmin: boolean;
  membershipSource?: "idp" | "korrekt";
  memberCount?: number;
}) {
  const base = `/groups/${props.group.login}`;
  return (
    <>
      <PageHeader
        title={props.group.name || props.group.login}
        description={`@${props.group.login}`}
        actions={
          props.canAdmin ? (
            <>
              <a class="btn" href={`${base}/issues`}>
                Issues
              </a>
              <a class="btn" href={`${base}/teams`}>
                Teams
              </a>
              <a class="btn" href={`${base}/settings`}>
                Group settings
              </a>
            </>
          ) : (
            <>
              <a class="btn" href={`${base}/issues`}>
                Issues
              </a>
              <a class="btn" href={`${base}/teams`}>
                Teams
              </a>
            </>
          )
        }
      />
      <div class="group-identity">
        <Avatar login={props.group.login} size={72} version={props.group.avatar} />
        <div>
          {props.group.description ? (
            <p class="page-description">{props.group.description}</p>
          ) : null}
          {props.membershipSource ? (
            <p class="muted group-membership">
              {props.membershipSource === "korrekt" ? (
                <>
                  Membership is managed in Korrekt
                  {props.memberCount !== undefined
                    ? ` — ${props.memberCount} ${props.memberCount === 1 ? "person" : "people"}`
                    : ""}
                  .
                </>
              ) : (
                <>Membership comes from the identity provider.</>
              )}
            </p>
          ) : null}
        </div>
      </div>

      <h2 class="section-heading">Teams</h2>
      {props.teams.length === 0 ? (
        <Empty>No teams yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.teams.map((team) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/teams/${team.slug}`}>{team.name}</a>
                  </div>
                  <div class="list__meta">
                    <span>
                      {team.members.length}{" "}
                      {team.members.length === 1 ? "member" : "members"}
                    </span>
                    {team.description ? <span>{team.description}</span> : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 class="section-heading">Repositories</h2>
      {props.repos.length === 0 ? (
        <Empty>This group has no repositories yet.</Empty>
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
                  {repo.description ? (
                    <div class="list__meta">{repo.description}</div>
                  ) : null}
                  {repo.topics && repo.topics.length > 0 ? (
                    <div class="list__meta">
                      {repo.topics.map((topic) => (
                        <a
                          class="tag tag--plain"
                          href={`/search?q=${encodeURIComponent(`topic:${topic}`)}&type=repositories`}
                        >
                          {topic}
                        </a>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div class="list__end">
                  <span class={repo.private ? "pill pill--draft" : "pill pill--open"}>
                    {repo.private ? "Private" : "Public"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function GroupTeamsPage(props: {
  group: GroupSummary;
  teams: TeamSummary[];
  canAdmin: boolean;
}) {
  const base = `/groups/${props.group.login}`;
  return (
    <>
      <PageHeader
        title={`${props.group.name || props.group.login} · Teams`}
        description="A team is a named set of people used to route and gate reviews."
        actions={
          <a class="btn" href={base}>
            Back to group
          </a>
        }
      />
      {props.canAdmin ? (
        <details class="panel">
          <summary class="btn">New team</summary>
          <form method="post" action={`${base}/teams`} class="form">
            <label class="field">
              <span class="field__label">Name</span>
              <input class="input" name="name" required placeholder="Security" />
            </label>
            <label class="field">
              <span class="field__label">Slug</span>
              <input
                class="input"
                name="slug"
                placeholder="security"
                pattern="[a-z0-9][a-z0-9\-]*"
              />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <input class="input" name="description" placeholder="Who this team is" />
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Create team
              </button>
            </div>
          </form>
        </details>
      ) : null}
      {props.teams.length === 0 ? (
        <Empty>No teams yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.teams.map((team) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="people" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/teams/${team.slug}`}>{team.name}</a>
                  </div>
                  <div class="list__meta">
                    <span>
                      @{props.group.login}/{team.slug}
                    </span>
                    {team.description ? <span>{team.description}</span> : null}
                  </div>
                  <div class="list__meta">
                    <span>
                      {team.members.length}{" "}
                      {team.members.length === 1 ? "member" : "members"}
                    </span>
                    {team.maintainers.length > 0 ? (
                      <span>maintainers: {team.maintainers.join(", ")}</span>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function TeamPage(props: {
  group: GroupSummary;
  team: TeamSummary;
  canManage: boolean;
  /** Repositories this team has been given, and the ones it could be given. */
  repositories: Array<{ repo: string; permission: string }>;
  available: string[];
}) {
  const base = `/groups/${props.group.login}/teams/${props.team.slug}`;
  return (
    <>
      <PageHeader
        title={props.team.name}
        description={`@${props.group.login}/${props.team.slug}${props.team.description ? ` · ${props.team.description}` : ""}`}
        actions={
          <a class="btn" href={`/groups/${props.group.login}/teams`}>
            Back to teams
          </a>
        }
      />

      <h2 class="section-heading">Members</h2>
      {props.team.members.length === 0 ? (
        <Empty>No members yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.team.members.map((login) => (
              <li class="list__row">
                <Avatar login={login} />
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/users/${login}`}>{login}</a>
                  </div>
                </div>
                <div class="list__end">
                  {props.team.maintainers.includes(login) ? (
                    <span class="pill">maintainer</span>
                  ) : null}
                  {props.canManage ? (
                    <a class="btn btn--sm btn--quiet" href={`${base}/members/${login}/remove`}>
                      Remove {login}…
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 class="section-heading">Repositories</h2>
      {props.repositories.length === 0 ? (
        <Empty>
          <p>This team has no repositories yet.</p>
          <p class="muted">
            A grant adds access for every team member; it never takes any away.
          </p>
        </Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.repositories.map((grant) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${grant.repo}`}>{grant.repo}</a>
                  </div>
                  <div class="list__meta">
                    <span class="pill pill--plain">{grant.permission}</span>
                  </div>
                </div>
                {props.canManage ? (
                  <div class="list__end">
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`${base}/repositories/remove?repo=${encodeURIComponent(grant.repo)}`}
                    >
                      Remove access…
                    </a>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {props.canManage ? (
        <>
          <h2 class="section-heading">Give this team a repository</h2>
          {props.available.length === 0 ? (
            <p class="muted">Every repository this group owns is already granted.</p>
          ) : (
            <form method="post" action={`${base}/repositories`} class="inline-form">
              <label class="visually-hidden" for="team-repo">Repository</label>
              <select id="team-repo" name="repo" required>
                {props.available.map((repo) => (
                  <option value={repo}>{repo}</option>
                ))}
              </select>
              <label class="visually-hidden" for="team-permission">Access</label>
              <select id="team-permission" name="permission">
                <option value="read">read</option>
                <option value="write">write</option>
                <option value="admin">admin</option>
              </select>
              <input type="hidden" name="action" value="add" />
              <button class="btn btn--primary" type="submit">
                Grant access
              </button>
            </form>
          )}

          <h2 class="section-heading">Add a member</h2>
          <form method="post" action={`${base}/members`} class="stack narrow-form">
            <label>
              Handle
              <input name="login" required placeholder="octocat" />
            </label>
            <label class="check">
              <input type="checkbox" name="maintainer" value="1" /> Can manage this team
            </label>
            <input type="hidden" name="action" value="add" />
            <button class="btn btn--primary" type="submit">
              Add member
            </button>
          </form>

          <h2 class="section-heading">Team settings</h2>
          <form method="post" action={`${base}/settings`} class="stack narrow-form">
            <label>
              Name
              <input name="name" value={props.team.name} required />
            </label>
            <label>
              Description
              <input name="description" value={props.team.description} />
            </label>
            <button class="btn" type="submit">
              Save team
            </button>
          </form>
        </>
      ) : null}
    </>
  );
}

export interface GroupMembership {
  source: "idp" | "korrekt";
  members: string[];
  admins: string[];
}

export interface GroupHookSummary {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  lastStatus?: number;
}

export interface GroupDeliverySummary {
  hookId: string;
  event: string;
  ok: boolean;
  status: number;
  at: number;
  error?: string;
}

export function GroupSettingsPage(props: {
  group: GroupSummary;
  canAdmin: boolean;
  membership: GroupMembership;
  webhooks?: GroupHookSummary[];
  deliveries?: GroupDeliverySummary[];
}) {
  const korrekt = props.membership.source === "korrekt";
  const roster = [...new Set([...props.membership.members, ...props.membership.admins])].sort();
  return (
    <SettingsLayout
      title={`${props.group.name || props.group.login} · Settings`}
      description="Name and description are presentation. Membership is either the identity provider's list or this group's own roster — the switch below says which."
      active="general"
      items={[
        { key: "general", label: "General", href: `/groups/${props.group.login}/settings` },
        { key: "teams", label: "Teams", href: `/groups/${props.group.login}/teams` },
        ...(props.canAdmin
          ? [{ key: "webhooks", label: "Webhooks", href: `/groups/${props.group.login}/settings#webhooks` }]
          : []),
        ...(props.canAdmin
          ? [
              {
                key: "audit",
                label: "Audit log",
                href: `/groups/${props.group.login}/audit`,
              },
            ]
          : []),
      ]}
    >
      <SettingsCard title="Group profile">
        <form method="post" action={`/groups/${props.group.login}/settings`} class="form">
          <label class="field">
            <span class="field__label">Display name</span>
            <input class="input" name="name" value={props.group.name} disabled={!props.canAdmin} />
          </label>
          <label class="field">
            <span class="field__label">Description</span>
            <input
              class="input"
              name="description"
              value={props.group.description}
              disabled={!props.canAdmin}
            />
          </label>
          {props.canAdmin ? (
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Save group
              </button>
            </div>
          ) : (
            <p class="muted">Only an administrator of this group can change these.</p>
          )}
        </form>
      </SettingsCard>

      <SettingsCard title="Avatar">
        <div class="cluster avatar-row">
          <Avatar login={props.group.login} size={64} version={props.group.avatar} />
          {props.canAdmin ? (
            <form
              method="post"
              action={`/groups/${props.group.login}/avatar`}
              class="inline-form"
              encType="multipart/form-data"
            >
              <label class="visually-hidden" for="group-avatar">
                Avatar image
              </label>
              <input
                class="input"
                id="group-avatar"
                type="file"
                name="avatar"
                accept="image/png,image/jpeg,image/webp"
                required
              />
              <button class="btn" type="submit">
                Upload
              </button>
            </form>
          ) : null}
        </div>
        <p class="field__hint">
          PNG, JPEG or WebP, 1 MiB or smaller. Without one, the group gets a generated tile.
        </p>
      </SettingsCard>

      <SettingsCard title="Membership">
        <p class="muted">
          {korrekt
            ? "Korrekt decides who is in this group. What the identity provider claims about it is ignored."
            : "The identity provider decides who is in this group, from the claims it sends. The roster below is not consulted for access."}
        </p>

        <form
          method="post"
          action={`/groups/${props.group.login}/settings/membership`}
          class="form"
        >
          <fieldset class="field field--group" disabled={!props.canAdmin}>
            <legend class="field__label">Who decides membership</legend>
            <label class="check-row">
              <input type="radio" name="membership_source" value="korrekt" checked={korrekt} />
              <span>
                <b>Korrekt</b> — manage the roster here. Works with no identity provider, and
                with one that sends no groups.
              </span>
            </label>
            <label class="check-row">
              <input type="radio" name="membership_source" value="idp" checked={!korrekt} />
              <span>
                <b>Identity provider</b> — the read and write claims decide. IdP groups win,
                including an empty list.
              </span>
            </label>
          </fieldset>
          {props.canAdmin ? (
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Save membership source
              </button>
            </div>
          ) : null}
        </form>

        {korrekt ? (
          roster.length === 0 ? (
            <p class="muted">Nobody yet. The first person added as an admin can add others.</p>
          ) : (
            <ul class="list">
              {roster.map((login) => (
                <li class="list__row">
                  <div class="list__main">
                    <div class="list__title">
                      <a href={`/users/${login}`}>{login}</a>
                    </div>
                    <div class="list__meta">
                      {props.membership.admins.includes(login) ? "admin" : "member"}
                    </div>
                  </div>
                  {props.canAdmin ? (
                    <div class="list__end">
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/groups/${props.group.login}/members/${login}/remove`}
                      >
                        Remove {login}
                      </a>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : (
          <p class="muted">
            Changing this roster here would change nothing: switch the source to Korrekt
            first.
          </p>
        )}
      </SettingsCard>

      {props.canAdmin && korrekt ? (
        <SettingsCard title="Add someone">
          <form method="post" action={`/groups/${props.group.login}/members`} class="form">
            <div class="field-row">
              <label class="field">
                <span class="field__label">Login</span>
                <input class="input" name="login" required placeholder="octocat" />
              </label>
              <label class="field">
                <span class="field__label">Role</span>
                <select class="select" name="role">
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </select>
              </label>
            </div>
            <input type="hidden" name="action" value="add" />
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Add
              </button>
            </div>
          </form>
        </SettingsCard>
      ) : null}

      {props.canAdmin ? (
        <div class="stack" id="webhooks">
          <SettingsCard title="Webhooks">
            <p class="muted">
              One hook here receives the events of every repository this group owns, instead
              of one hook per repository. Deliveries are signed with the secret you give, and
              the same delivery log is kept.
            </p>

            {(props.webhooks ?? []).length === 0 ? (
              <p class="muted">No webhooks yet.</p>
            ) : (
              <ul class="list">
                {(props.webhooks ?? []).map((hook) => (
                  <li class="list__row">
                    <div class="list__main">
                      <div class="list__title">
                        <code>{hook.url}</code>
                      </div>
                      <div class="list__meta">
                        <span>{hook.events.join(", ")}</span>
                        {hook.active ? null : <span>· paused</span>}
                        <span>
                          {hook.lastStatus === undefined
                            ? "· never delivered"
                            : `· last response ${hook.lastStatus || "none"}`}
                        </span>
                      </div>
                    </div>
                    <div class="list__end">
                      <form
                        method="post"
                        action={`/groups/${props.group.login}/settings/hooks/${hook.id}/ping`}
                      >
                        <button class="btn btn--sm" type="submit">
                          Send a ping
                        </button>
                      </form>
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/groups/${props.group.login}/settings/hooks/${hook.id}/delete`}
                      >
                        Delete webhook…
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {(props.deliveries ?? []).length > 0 ? (
              <div class="table-scroll">
                <table class="table">
                  <caption class="visually-hidden">
                    The last deliveries of this group's hooks
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Result</th>
                      <th scope="col">Event</th>
                      <th scope="col">Response</th>
                      <th scope="col">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(props.deliveries ?? []).map((delivery) => (
                      <tr>
                        <td>{delivery.ok ? "delivered" : "failed"}</td>
                        <td>{delivery.event}</td>
                        <td>
                          {/* The raw error is a sentence; a page of it helps nobody. */}
                          {delivery.status === 0
                            ? (delivery.error ?? "no response").slice(0, 90)
                            : delivery.status}
                        </td>
                        <td>
                          <RelativeTime value={delivery.at * 1000} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </SettingsCard>

          <SettingsCard title="Add a webhook">
            <form
              method="post"
              action={`/groups/${props.group.login}/settings/hooks`}
              class="form"
            >
              <label class="field">
                <span class="field__label">Payload URL</span>
                <input
                  class="input"
                  name="url"
                  type="url"
                  required
                  placeholder="https://example.com/hook"
                />
              </label>
              <label class="field">
                <span class="field__label">Secret</span>
                <input
                  class="input"
                  name="secret"
                  type="password"
                  placeholder="used to sign each delivery"
                />
              </label>
              <fieldset class="field field--group">
                <legend class="field__label">Events</legend>
                {["push", "issues", "issue_comment", "pull_request", "release"].map((event) => (
                  <label class="check-row">
                    <input
                      type="checkbox"
                      name="events"
                      value={event}
                      checked={event === "push"}
                    />
                    <span>{event}</span>
                  </label>
                ))}
                <label class="check-row">
                  <input type="checkbox" name="events" value="*" />
                  <span>everything</span>
                </label>
              </fieldset>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Add webhook
                </button>
              </div>
            </form>
          </SettingsCard>
        </div>
      ) : null}

      {props.canAdmin ? (
        <SettingsCard title="Delete this group">
          <p class="muted">
            Deleting a group removes its roster and its teams. It is refused while the group
            still owns repositories: delete those first, or they become state nobody
            administers.
          </p>
          <form method="post" action={`/groups/${props.group.login}/delete`} class="form">
            <label class="check-row">
              <input type="checkbox" name="confirm" value="1" required />
              <span>I understand this cannot be undone</span>
            </label>
            <div class="form__actions">
              <button class="btn" type="submit">
                Delete {props.group.name || props.group.login}
              </button>
            </div>
          </form>
        </SettingsCard>
      ) : null}
    </SettingsLayout>
  );
}

export function DevicePage(props: {
  login: string | null;
  userCode?: string;
  error?: string;
  approved?: boolean;
  next?: string;
}) {
  return (
    <div class="device-page">
      <div class="auth-card wide">
        <div class="tile-kicker">Device sign-in</div>
        <h1>Connect a device</h1>
        <p class="lead">
          Enter the code a client is showing you — <code>gh auth login</code> prints one.
        </p>

        {props.approved ? (
          <StatusMessage>
            Approved. The device now has its own token; you can close this window.
          </StatusMessage>
        ) : props.login ? (
          <form method="post" action="/login/device" class="stack">
            <fieldset class="code-field">
              <legend>Code</legend>
              <div class="code-boxes" id="device-code-boxes">
                {Array.from({ length: 8 }, (_, index) => {
                  const chars = (props.userCode ?? "").replace(/[^A-Za-z0-9]/g, "");
                  return (
                    <input
                      name={`c${index + 1}`}
                      value={chars[index] ?? ""}
                      maxlength={1}
                      required
                      autocomplete={index === 0 ? "one-time-code" : "off"}
                      autocapitalize="characters"
                      spellcheck={false}
                      aria-label={`Character ${index + 1} of 8`}
                    />
                  );
                })}
              </div>
              <p class="muted code-hint">
                Eight characters, letters and digits. The dash is not part of the code.
              </p>
            </fieldset>
            {props.error ? (
              <p class="notice notice--fail" role="alert">
                {props.error}
              </p>
            ) : null}
            <div class="cluster">
              <button class="btn btn--primary" type="submit">
                Approve this device
              </button>
              <a class="btn" href="/">
                Cancel
              </a>
            </div>
            <script
              dangerouslySetInnerHTML={{
                __html: `(() => {
  const group = document.getElementById("device-code-boxes");
  if (!group) return;
  const boxes = Array.from(group.querySelectorAll("input"));
  const form = group.closest("form");
  const complete = () => boxes.every((box) => box.value);
  const maybeSubmit = () => {
    if (complete() && form) setTimeout(() => form.requestSubmit(), 120);
  };
  const fillFrom = (start, text) => {
    const chars = text.toUpperCase().replace(/[^A-Z0-9]/g, "").split("");
    let index = start;
    for (const char of chars) {
      if (index >= boxes.length) break;
      boxes[index].value = char;
      index += 1;
    }
    boxes[Math.min(index, boxes.length - 1)].focus();
    if (index >= boxes.length) boxes[boxes.length - 1].blur();
    maybeSubmit();
  };
  boxes.forEach((box, index) => {
    box.addEventListener("input", () => {
      const value = box.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      box.value = value.slice(-1);
      if (box.value && index < boxes.length - 1) boxes[index + 1].focus();
      maybeSubmit();
    });
    box.addEventListener("keydown", (event) => {
      if (event.key === "Backspace" && !box.value && index > 0) {
        boxes[index - 1].value = "";
        boxes[index - 1].focus();
        event.preventDefault();
      } else if (event.key === "ArrowLeft" && index > 0) {
        boxes[index - 1].focus();
        event.preventDefault();
      } else if (event.key === "ArrowRight" && index < boxes.length - 1) {
        boxes[index + 1].focus();
        event.preventDefault();
      }
    });
    box.addEventListener("paste", (event) => {
      const text = (event.clipboardData || window.clipboardData).getData("text");
      if (!text) return;
      event.preventDefault();
      fillFrom(index, text);
    });
  });
})();`,
              }}
            />
          </form>
        ) : (
          <p>
            <a href={`/login?next=${encodeURIComponent(props.next ?? "/login/device")}`}>
              Sign in
            </a>{" "}
            to approve this device, or <a href="/">cancel</a>.
          </p>
        )}

        <p class="muted">
          A device token carries your groups, so it can read and write everything you can.
          Revoke it under <a href="/settings/tokens">Access tokens</a> by rotating the
          signing secret, or ask an administrator to revoke its identifier.
        </p>
      </div>
    </div>
  );
}

export function HomePage(props: { repos: RepoSummary[]; viewer: string | null }) {
  return (
    <>
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <span>Repositories</span>
          </h1>
          <p class="lede row-gap">
            {props.viewer
              ? "Everything you can read, newest activity first."
              : "Public repositories. Sign in to see the ones your groups grant."}
          </p>
        </div>
        {props.viewer ? (
          <div class="cluster">
            <a class="btn btn--primary" href="/new">
              <Icon name="plus" size={17} />
              New repository
            </a>
          </div>
        ) : null}
      </div>

      {props.repos.length === 0 ? (
        <section class="card">
          <div class="card__body">
            <div class="empty">
              <p>
                {props.viewer
                  ? "No repositories yet. Create one, or push to an existing one."
                  : "Sign in to see your repositories."}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section class="card">
          <ul class="list">
            {props.repos.map((repo) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="repo" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`/${repo.full_name}`}>{repo.full_name}</a>{" "}
                    <span class={repo.private ? "pill pill--draft" : "pill"}>
                      {repo.private ? "Private" : "Public"}
                    </span>
                  </div>
                  {repo.description ? (
                    <div class="list__meta">{repo.description}</div>
                  ) : null}
                </div>
                <div class="list__end">
                  <RelativeTime value={repo.pushed_at ?? repo.updated_at} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function LoginPage(props: {
  devLogin: boolean;
  oidc?: boolean;
  error?: string;
  next?: string;
  /** Email codes need a mailbox to send to, so the form appears only when one is set up. */
  emailSignIn?: boolean;
  /** Passkeys need a browser ceremony; the button is rendered whenever one can run. */
  passkey?: boolean;
  /** Set once a code has been asked for: the page then asks for the code itself. */
  codeRequest?: { login: string; purpose: "sign-in" | "recovery" };
  notice?: string;
}) {
  const devForm = () => (
    <form method="post" action="/login" class="stack">
      {props.next ? <input type="hidden" name="next" value={props.next} /> : null}
      <p class="muted">
        Local development only. Never enable this on a host other people can reach.
      </p>
      <label>
        Login
        <input name="login" required autocomplete="username" placeholder="octocat" />
      </label>
      <div class="field-row">
        <label>
          Subject
          <input name="sub" placeholder="user-1" />
        </label>
        <label>
          Name
          <input name="name" placeholder="Octo Cat" />
        </label>
      </div>
      <div class="field-row">
        <label>
          Email
          <input name="email" type="email" placeholder="octo@example.com" />
        </label>
        <label>
          Groups
          <input name="groups" placeholder="korrekt:acme:write, korrekt:acme:read" />
        </label>
      </div>
      <button class="btn btn--primary" type="submit">
        Sign in
      </button>
    </form>
  );

  return (
    <>
      <div class="auth-screen">
        <section class="auth-brand">
          <div class="brand">
            <span class="brand-mark">K</span>
            <span class="brand-name">Korrekt</span>
            <span class="brand-badge">ALPHA</span>
          </div>
          <div class="auth-hero">
            <div class="huge-k" aria-hidden="true">K</div>
            <h2 aria-label="Correct, we build.">
              Correct,<br />we <em class="rotor" id="slogan-rotor">build</em>
            </h2>
            <p>
              A self-hosted secure Git forge built on {" "}
              <a href="https://enroute.sh" rel="noreferrer noopener">
                Enroute
              </a>
              .
            </p>
          </div>
        </section>

        <section class="auth-panel">
          <div class="auth-card">
            <div class="tile-kicker">Sign in</div>
            <h1>Sign in to Korrekt</h1>
            {/* Only a page with nothing to click has to explain itself; the rest says
                the same thing the buttons do. */}
            {!props.oidc && !props.devLogin && !props.emailSignIn && !props.passkey ? (
              <p class="lead">Browser sign-in needs an OIDC issuer.</p>
            ) : props.passkey ? (
              // The approved sign-in says what its order means; without this the page asks
              // the reader to guess why one row is yellow and the others are not.
              <p class="lead">Passkeys first. Email as recovery.</p>
            ) : null}

            {props.error ? <div class="flash error">{props.error}</div> : null}

            {/* The approved sign-in leads with the passkey, because it is the only method
                that neither leaves the page nor waits for mail. Single sign-on is the
                quiet row beside it, and the yellow goes to whichever one is the way in. */}
            {props.oidc ? (
              <a class={props.passkey ? "auth-method" : "auth-method primary"} href="/login?sso=1">
                <span class="method-icon">
                  <Icon name="globe" size={14} />
                </span>
                Continue with SSO <span class="arrow" aria-hidden="true">→</span>
              </a>
            ) : null}

            {props.oidc && props.passkey ? <div class="divider">or</div> : null}

            {props.passkey ? (
              <>
                <button class="auth-method primary" type="button" id="passkey-signin">
                  <span class="method-icon">
                    <Icon name="key" size={15} />
                  </span>
                  Use a passkey <span class="arrow" aria-hidden="true">→</span>
                </button>
                <p class="muted" id="passkey-signin-status" role="status"></p>
              </>
            ) : null}

            {props.devLogin && !props.oidc ? devForm() : null}

            {props.devLogin && props.oidc ? (
              <details class="dev-login">
                <summary>Development sign-in</summary>
                {devForm()}
              </details>
            ) : null}

            {props.notice ? <div class="flash">{props.notice}</div> : null}

            {props.emailSignIn ? <div class="divider">or</div> : null}

            {props.emailSignIn && props.codeRequest ? (
              <form method="post" action="/login/email/verify" class="stack">
                <input type="hidden" name="login" value={props.codeRequest.login} />
                <input type="hidden" name="purpose" value={props.codeRequest.purpose} />
                {props.next ? <input type="hidden" name="next" value={props.next} /> : null}
                <label class="field">
                  <span class="field__label">Code</span>
                  <input
                    class="input"
                    name="code"
                    required
                    autocomplete="one-time-code"
                    inputmode="numeric"
                    placeholder="XXXX-XXXX"
                  />
                </label>
                <div class="form__actions">
                  <button class="btn btn--primary" type="submit">
                    Sign in
                  </button>
                </div>
              </form>
            ) : null}

            {props.emailSignIn && !props.codeRequest ? (
              <form method="post" action="/login/email" class="form">
                {props.next ? <input type="hidden" name="next" value={props.next} /> : null}
                <label class="field">
                  <span class="field__label">Email or login</span>
                  <input
                    class="input"
                    name="login"
                    required
                    autocomplete="username"
                    placeholder="octocat"
                  />
                </label>
                <div class="form__actions">
                  <button class="btn" type="submit" name="purpose" value="sign-in">
                    Email me a code
                  </button>
                  <button class="btn btn--quiet" type="submit" name="purpose" value="recovery">
                    Recover my account
                  </button>
                </div>
              </form>
            ) : null}

            {!props.oidc && !props.devLogin && !props.emailSignIn ? (
              <p class="muted">
                Use an access token with <code>git</code> and <code>gh</code>, or set{" "}
                <code>KORREKT_DEV_LOGIN=1</code> for local work.
              </p>
            ) : null}

            {/* A sign-in page is a place people arrive at by accident — a link to a
                private page, a stale tab, a cancelled round trip to the identity
                provider. Without this there is no way out of it. */}
            <nav class="auth-exit" aria-label="Leave sign-in">
              <a href="/">Cancel and return to Korrekt</a>
            </nav>
          </div>
        </section>
      </div>
      {props.passkey ? (
        <script
          dangerouslySetInnerHTML={{
            __html: `(() => {
  const button = document.getElementById("passkey-signin");
  const status = document.getElementById("passkey-signin-status");
  if (!button || !status) return;
  const say = (text) => { status.textContent = text; };
  if (!window.PublicKeyCredential || !PublicKeyCredential.parseRequestOptionsFromJSON) {
    button.hidden = true;
    return;
  }
  const post = async (path, body) => {
    const answer = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error(data.message || "The forge refused the request.");
    return data;
  };
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      say("Waiting for your authenticator\u2026");
      const { challengeId, options } = await post("/login/passkey/options");
      const credential = await navigator.credentials.get(
        PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey),
      );
      if (!credential) throw new Error("The authenticator returned nothing.");
      await post("/login/passkey", { challengeId, credential: credential.toJSON() });
      const next = ${JSON.stringify(props.next ?? "/")};
      window.location.assign(next);
    } catch (error) {
      say(
        error && error.name === "NotAllowedError"
          ? "Cancelled."
          : String((error && error.message) || error),
      );
      button.disabled = false;
    }
  });
})();`,
          }}
        />
      ) : null}
      <script
        dangerouslySetInnerHTML={{
          __html: `(() => {
  const words = ["build", "create", "hack", "break", "invent", "ship", "fix", "maintain"];
  const rotor = document.getElementById("slogan-rotor");
  if (!rotor) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let index = 0;
  setInterval(() => {
    rotor.classList.add("swap");
    setTimeout(() => {
      index = (index + 1) % words.length;
      rotor.textContent = words[index];
      rotor.classList.remove("swap");
    }, 180);
  }, 2200);
})();`,
        }}
      />
    </>
  );
}

export function TokensPage(props: {
  viewer: string;
  token?: string;
  flash?: string;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="Tokens are how scripts and gh authenticate."
      active="tokens"
      items={SETTINGS_NAV}
    >
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}
      {props.token ? (
        <SettingsCard title="Your new token">
          <p class="muted">
            This is the only time it is shown. Copy it into the client now; revoking it
            later records its identifier and nothing else.
          </p>
          <pre class="token-box">
            <code>{props.token}</code>
          </pre>
        </SettingsCard>
      ) : null}

      <SettingsCard title="Create a token">
        <form method="post" action="/settings/tokens" class="form">
          <div class="notice">
            <Icon name="lock" size={20} />
            <div>
              A token is a password that never expires on its own. Prefer{" "}
              <code class="mono">gh auth login</code>, which uses the device flow instead.
            </div>
          </div>
          <label class="field">
            <span class="field__label">Label</span>
            <input class="input" name="label" placeholder="Laptop" />
            <span class="field__hint">Something you will recognise in six months.</span>
          </label>
          <label class="field">
            <span class="field__label">Expiry</span>
            <input
              class="input input--narrow num"
              name="days"
              type="number"
              min="1"
              max="365"
              value="30"
            />
            <span class="field__hint">Days from today.</span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Create token
            </button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="Revoke a token">
        <form method="post" action="/settings/tokens/revoke" class="form">
          <label class="field">
            <span class="field__label">Token</span>
            <input class="input mono" name="token" placeholder="k1.…" required />
            <span class="field__hint">
              Revoking is immediate: the next request with this token is refused.
            </span>
          </label>
          <label class="check-row">
            <input type="checkbox" name="confirm" value="1" required />
            <span>I understand this token stops working immediately.</span>
          </label>
          <div class="form__actions">
            <button class="btn btn--danger" type="submit">
              Revoke
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}

export function RepoPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  readme?: string | null;
  readmeName?: string | null;
  branches: Array<{ name: string }>;
  tags?: Array<{ name: string }>;
  entries?: Array<{ name: string; path: string; type: string }>;
  head?: { sha: string; commit: { message: string; author: { name: string; date: string } } } | null;
  latestRelease?: { name: string | null; tag_name: string; published_at: string | null } | null;
  contributors?: Array<{ login: string; contributions: number }>;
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
        <div>
          <h1 class="crumbs crumbs--lg">
            <a href={`/${owner}`}>{owner}</a>
            <span class="crumbs__sep">/</span>
            <span>{props.repo.name}</span>
          </h1>
          <div class="cluster row-gap">
            <span class={props.repo.private ? "pill pill--draft" : "pill"}>
              {props.repo.private ? "Private" : "Public"}
            </span>
            {props.repo.archived ? <span class="pill pill--draft">Archived</span> : null}
          </div>
        </div>

        <div class="cluster">
          {typeof props.repo.viewer_starred === "boolean" ? (
            <>
              <form method="post" action={`${base}/${props.repo.viewer_watching ? "unwatch" : "watch"}`}>
                <button
                  class="btn btn--count"
                  type="submit"
                  aria-pressed={props.repo.viewer_watching}
                >
                  <Icon name={props.repo.viewer_watching ? "eye-solid" : "eye"} size={16} />
                  {props.repo.viewer_watching ? "Watching" : "Watch"}
                </button>
              </form>
              <form method="post" action={`${base}/${props.repo.viewer_starred ? "unstar" : "star"}`}>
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
            <details class="clone-menu">
              <summary class="btn">
                <Icon name="code" size={16} />
                Clone
              </summary>
              <div class="clone-panel">
                <code class="clone-url">git clone {props.repo.clone_url}</code>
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

            {entries.length > 0 ? (
              <ul class="list">
                {entries.map((entry) => (
                  <li class="list__row">
                    <span
                      class={entry.type === "dir" ? "list__icon list__icon--dir" : "list__icon"}
                    >
                      <Icon name={entry.type === "dir" ? "folder" : "file"} size={19} />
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
                <Empty>
                  This repository is empty. Push a branch and it will appear here.
                </Empty>
              </div>
            )}
          </section>

          {props.readme ? (
            <section class="card">
              <div class="card__head">
                <span class="card__title">{props.readmeName ?? "README.md"}</span>
                <div class="cluster">
                  <a class="btn btn--sm" href={`${base}/blob/${ref}/${props.readmeName ?? "README.md"}`}>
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

        <aside class="desk__facts facts">
          <div class="facts__block">
            <h2 class="facts__title">About</h2>
            <p class={props.repo.description ? "small" : "small muted"}>
              {props.repo.description || "No description yet."}
            </p>
            {topics.length > 0 ? (
              <div class="cluster row-gap">
                {topics.map((topic) => (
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

          {contributors.length > 0 ? (
            <div class="facts__block">
              <h2 class="facts__title">
                Contributors <span class="pill">{contributors.length}</span>
              </h2>
              <div class="stack-avatars">
                {contributors.slice(0, 8).map((person) => (
                  <Avatar login={person.login} size={28} />
                ))}
              </div>
            </div>
          ) : null}
        </aside>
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

export function TreePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  entries: Array<{ name: string; path: string; type: string; size?: number }>;
}) {
  return (
    <>
      <div class="page__head page__head--rule">
        <div>
          <h1 class="crumbs">
            <a href={`/${props.repo.full_name}/tree/${props.ref}`}>{props.repo.full_name}</a>
            {props.path
              ? props.path.split("/").map((part, index, all) => (
                  <>
                    <span class="crumbs__sep">/</span>
                    <a
                      href={`/${props.repo.full_name}/tree/${props.ref}/${all.slice(0, index + 1).join("/")}`}
                    >
                      {part}
                    </a>
                  </>
                ))
              : null}
          </h1>
        </div>
      </div>
      <section class="card">
        <ul class="list">
          {props.entries.map((entry) => (
            <li class="list__row">
              <span
                class={entry.type === "dir" ? "list__icon list__icon--dir" : "list__icon"}
              >
                <Icon name={entry.type === "dir" ? "folder" : "file"} size={19} />
              </span>
              <div class="list__main">
                <div class="list__title">
                  <a
                    href={`/${props.repo.full_name}/${entry.type === "dir" ? "tree" : "blob"}/${props.ref}/${entry.path}`}
                  >
                    {entry.name}
                    {entry.type === "dir" ? "/" : ""}
                  </a>
                </div>
              </div>
              <div class="list__end">
                {entry.type === "dir" ? "" : (entry.size ?? "")}
              </div>
            </li>
          ))}
        </ul>
      </section>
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
      <div class="page__head page__head--rule">
        <div>
          <h1 class="crumbs">
            <a href={`/${props.repo.full_name}/tree/${props.ref}`}>{props.repo.full_name}</a>
            {props.path.split("/").map((part, index, all) => (
              <>
                <span class="crumbs__sep">/</span>
                <a
                  href={`/${props.repo.full_name}/blob/${props.ref}/${all.slice(0, index + 1).join("/")}`}
                >
                  {part}
                </a>
              </>
            ))}
          </h1>
        </div>
        <div class="cluster">
          <ViewSwitch />
          <a
            class="btn btn--sm"
            href={`/${props.repo.full_name}/blame/${props.ref}/${props.path}`}
          >
            Blame
          </a>
          <a
            class="btn btn--sm"
            href={`/${props.repo.full_name}/raw/${props.ref}/${props.path}`}
          >
            Raw
          </a>
        </div>
      </div>
      {props.markdown ? (
        <section class="card">
          <div class="card__head">
            <span class="card__title">{props.path.split("/").pop()}</span>
          </div>
          <div class="card__body">
            <div class="prose">
              {/* A README's own h1 would outrank the page that contains it (0065). */}
              <Markdown source={props.text} demote />
            </div>
          </div>
        </section>
      ) : (
        <section class="card">
          <div class="code">
            {lines.map((line, index) => (
              <div class="code__line">
                <span>{index + 1}</span>
                <code>{line === "" ? " " : line}</code>
              </div>
            ))}
          </div>
        </section>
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
      <PageHeader
        title={`Commits on ${props.ref}`}
        description={`${props.commits.length} ${props.commits.length === 1 ? "commit" : "commits"}, newest first.`}
      />
      <section class="card">
        <ul class="list">
          {props.commits.map((commit) => (
            <li class="list__row">
              <div class="list__main">
                <div class="list__title">
                  <a href={`/${props.repo.full_name}/commit/${commit.sha}`}>
                    {commit.commit.message.split("\n")[0]}
                  </a>
                </div>
                <div class="list__meta">
                  {commit.commit.author.name} · {commit.commit.author.date.slice(0, 10)}
                </div>
              </div>
              <div class="list__end">
                <code class="sha">{commit.sha.slice(0, 7)}</code>
              </div>
            </li>
          ))}
        </ul>
      </section>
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
  diff?: string;
}) {
  return (
    <>
      <PageHeader
        title={props.commit.commit.message.split("\n")[0] ?? ""}
        description={`${props.commit.commit.author.name} committed on ${props.commit.commit.author.date.slice(0, 10)} · ${props.commit.sha.slice(0, 7)}`}
      />
      <section class="card">
        <div class="card__body">
          <div class="commit-message markdown-body">
            <pre>{props.commit.commit.message}</pre>
          </div>
        </div>
      </section>
      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Files changed</h2>
          <div class="cluster">
            <span class="muted small">
              {props.files.length} {props.files.length === 1 ? "file" : "files"}
            </span>
          </div>
        </div>
        <ul class="list">
          {props.files.map((file) => (
            <li class="list__row">
              <span
                class={`pill ${
                  file.status === "added"
                    ? "pill--open"
                    : file.status === "removed"
                      ? "pill--fail"
                      : "pill--warn"
                }`}
              >
                {file.status}
              </span>
              <div class="list__main">
                <div class="list__title">
                  <code>{file.filename}</code>
                </div>
                <div class="list__meta">
                  <span>+{file.additions}</span>
                  <span>−{file.deletions}</span>
                </div>
              </div>
              <div class="list__end">
                <a
                  class="btn btn--sm"
                  href={`/${props.repo.full_name}/blame/${props.commit.sha}/${file.filename}`}
                >
                  Blame
                </a>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Diff</h2>
        </div>
        <div class="card__body card__body--tight">
          <DiffView
            text={props.diff}
            empty="This commit has no diff to show: nothing changed, or it could not be read."
          />
        </div>
      </section>
    </>
  );
}

export function BlamePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  lines: Array<{
    line_number: number;
    content: string;
    commit_sha: string;
    commit: { author: { name: string; date: string } };
  }>;
}) {
  return (
    <>
      <div class="page__head page__head--rule">
        <div>
          <h1 class="crumbs">
            <a href={`/${props.repo.full_name}/blob/${props.ref}/${props.path}`}>
              {props.path}
            </a>
            <span class="crumbs__sep">·</span>
            <span>blame</span>
          </h1>
        </div>
      </div>
      <section class="card">
        <div class="table-scroll">
          <table class="table">
            <tbody>
              {props.lines.map((line) => (
                <tr>
                  <td class="mono">
                    {line.commit_sha.slice(0, 7)}
                    <div class="muted">{line.commit.author.name}</div>
                  </td>
                  <td class="num">{line.line_number}</td>
                  <td class="line-code">
                    <code>{line.content === "" ? " " : line.content}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/**
 * A branch or tag name is a path, not a segment: `feature/widgets` has to survive a URL
 * and a form action unchanged, and every page that links to one builds it this way.
 */
export function refPath(name: string): string {
  return name.split("/").map(encodeURIComponent).join("/");
}

export interface RefRow {
  name: string;
  sha: string;
  /** The repository's default branch, which cannot be deleted while it holds the title. */
  isDefault?: boolean;
  /** A protection rule covers this ref; the delete page says what that means for it. */
  protected?: boolean;
  /** A `pr/<owner>/…` branch, with the pull request it belongs to (0050, 0054). */
  proposal?: { number: number; owner: string; draft: boolean };
}

/**
 * Branches and tags, with the labels a reader needs *before* acting: which one is the
 * default (so which one this repository promises to keep) and which are protected. The
 * actions are plain links and forms, so the page works with JavaScript off (D22).
 */
export function RefsPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  kind: "branch" | "tag";
  refs: RefRow[];
  canWrite: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const area = props.kind === "branch" ? "branches" : "tags";
  const noun = props.kind === "branch" ? "branch" : "tag";
  const defaultBranch = props.repo.default_branch ?? "main";
  // 0050: proposal branches are ordinary refs under `pr/<owner>/…`, so the list has to
  // separate them or they read as branches the write team made.
  const proposalRefs =
    props.kind === "branch" ? props.refs.filter((ref) => ref.name.startsWith("pr/")) : [];
  const otherRefs = props.refs.filter((ref) => !proposalRefs.includes(ref));

  const row = (ref: RefRow) => (
    <li class="list__row">
      <span class="list__icon">
        <Icon name={props.kind === "branch" ? "branch" : "tag"} size={19} />
      </span>
      <div class="list__main">
        <div class="list__title">
          <a href={`${base}/tree/${refPath(ref.name)}`}>{ref.name}</a>
        </div>
        <div class="list__meta">
          {ref.isDefault ? <span class="pill">Default</span> : null}
          {ref.protected ? <span class="pill pill--warn">Protected</span> : null}
          {ref.proposal ? (
            <>
              {ref.proposal.number > 0 ? (
                <span class={`pill ${ref.proposal.draft ? "pill--draft" : "pill--open"}`}>
                  {ref.proposal.draft ? "Draft" : "Ready"}
                </span>
              ) : null}
              <span>owned by @{ref.proposal.owner}</span>
            </>
          ) : null}
          <code>{ref.sha.slice(0, 7)}</code>
        </div>
      </div>
      <div class="list__end">
        {ref.proposal ? (
          ref.proposal.number > 0 ? (
            <a class="btn btn--sm" href={`${base}/pull/${ref.proposal.number}`}>
              Pull request #{ref.proposal.number}
            </a>
          ) : (
            <span>no open pull request</span>
          )
        ) : null}
        {props.kind === "branch" && !ref.isDefault ? (
          <a
            class="btn btn--sm"
            href={`${base}/compare/${refPath(defaultBranch)}...${refPath(ref.name)}`}
          >
            Compare
          </a>
        ) : null}
        {props.canWrite && !ref.isDefault ? (
          <a
            class="btn btn--sm"
            href={`${base}/${area}/${refPath(ref.name)}/delete`}
          >
            Delete
          </a>
        ) : null}
      </div>
    </li>
  );

  const card = (rows: Child) => (
    <section class="card">
      <ul class="list">{rows}</ul>
    </section>
  );

  return (
    <>
      <PageHeader
        title={props.kind === "branch" ? "Branches" : "Tags"}
        description={
          props.kind === "branch"
            ? `The default branch is ${defaultBranch}, and it cannot be deleted. Deleting ` +
              "another branch removes the ref; the commits stay in the repository."
            : "A tag is a fixed name for a commit. Deleting one leaves the commit — and any " +
              "release pointing at it — untouched."
        }
        actions={
          props.canWrite ? (
            <a class="btn btn--primary" href={`${base}/${area}/new`}>
              New {noun}
            </a>
          ) : null
        }
      />
      {proposalRefs.length > 0 ? (
        <>
          <h2 class="section-heading">Proposal branches</h2>
          <p class="muted">
            Branches under <code>pr/</code> come from contributors outside the write team.
            Each one belongs to one account and one pull request, and is an ordinary branch
            otherwise: fetch and check it out like any other.
          </p>
          {card(proposalRefs.map(row))}
        </>
      ) : null}
      {otherRefs.length === 0 ? (
        proposalRefs.length > 0 ? null : <Empty>Nothing here yet.</Empty>
      ) : proposalRefs.length > 0 ? (
        <>
          <h2 class="section-heading">
            {props.kind === "branch" ? "Other branches" : "Tags"}
          </h2>
          {card(otherRefs.map(row))}
        </>
      ) : (
        card(otherRefs.map(row))
      )}
    </>
  );
}

/**
 * The create form. `error` is a sentence the route derived from the API's rule, not a
 * thrown exception: a refused name comes back to the same form with the reason attached.
 */
export function NewRefPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  kind: "branch" | "tag";
  sources: Array<{ name: string; group: "branch" | "tag" }>;
  name?: string;
  source?: string;
  error?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const area = props.kind === "branch" ? "branches" : "tags";
  const noun = props.kind === "branch" ? "branch" : "tag";
  const chosen = props.source ?? props.repo.default_branch;

  return (
    <FormPage
      title={`New ${noun}`}
      description={
        props.kind === "branch"
          ? "A branch starts at an existing commit. Pick the branch or tag to start from."
          : "A tag names a commit for good. Pick the branch or tag whose tip to tag."
      }
    >
      {props.error ? (
        <StatusMessage tone="fail">
          <span role="alert">{props.error}</span>
        </StatusMessage>
      ) : null}
      <form method="post" action={`${base}/${area}/new`} class="form">
        <label class="field">
          <span class="field__label">{noun === "branch" ? "Branch name" : "Tag name"}</span>
          <input
            class="input input--narrow mono"
            name="name"
            value={props.name ?? ""}
            required
            autocomplete="off"
            placeholder={props.kind === "branch" ? "feature/widgets" : "v1.0.0"}
          />
        </label>
        <label class="field">
          <span class="field__label">Source</span>
          <select class="select select--narrow" name="source">
            {(["branch", "tag"] as const).map((group) => (
              <optgroup label={group === "branch" ? "Branches" : "Tags"}>
                {props.sources
                  .filter((source) => source.group === group)
                  .map((source) => (
                    <option value={source.name} selected={source.name === chosen}>
                      {source.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create {noun}
          </button>
        </div>
      </form>
    </FormPage>
  );
}

/**
 * The confirmation before a ref disappears. A delete is reachable by a GET link, so the
 * GET must not delete: this page states what the delete will do, and the form is what
 * actually writes.
 */
export function DeleteRefPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  kind: "branch" | "tag";
  ref: RefRow;
}) {
  const base = `/${props.repo.full_name}`;
  const area = props.kind === "branch" ? "branches" : "tags";
  const noun = props.kind === "branch" ? "branch" : "tag";
  const refname = `refs/${props.kind === "branch" ? "heads" : "tags"}/${props.ref.name}`;

  return (
    <FormPage
      title={`Delete ${noun}`}
      description={`This deletes ${refname} at ${props.ref.sha.slice(0, 7)}. The commits stay in the repository, but nothing points at them until another branch or tag does.`}
    >
      {props.ref.isDefault ? (
        <StatusMessage tone="fail">
          <span role="alert">
            This is the default branch. It cannot be deleted while it is the default: choose
            another default branch first.
          </span>
        </StatusMessage>
      ) : null}
      {props.ref.protected && !props.ref.isDefault ? (
        <p class="muted">
          A protection rule covers this {noun}. If it blocks deletions, the API will refuse
          and this page will say so — nothing is deleted quietly.
        </p>
      ) : null}
      <form
        method="post"
        action={`${base}/${area}/${refPath(props.ref.name)}/delete`}
        class="form"
      >
        <label class="check-row">
          <input type="checkbox" name="confirm" value="1" required />
          <span>I understand this deletes the {noun}</span>
        </label>
        <div class="form__actions">
          <button class="btn" type="submit">
            Delete {noun}
          </button>
          <a class="btn btn--quiet" href={`${base}/${area}`}>
            Cancel
          </a>
        </div>
      </form>
    </FormPage>
  );
}

/**
 * `base...head`: what a branch adds on top of another, as GitHub's compare view shows it.
 * The pull-request form lives here with both refs already filled in, so "compare" turns
 * into "propose" without retyping them.
 */
export function ComparePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  base: string;
  head: string;
  status: string;
  ahead: number;
  commits: Array<{
    sha: string;
    commit: { message: string; author: { name: string; date: string } };
  }>;
  files: Array<{ filename: string; status: string }>;
  canWrite: boolean;
  /** Bare `/compare` has no head yet; the ref picker is built from these. */
  branches?: Array<{ name: string }>;
}) {
  const base = `/${props.repo.full_name}`;
  const same = props.status === "identical";

  // GitHub's empty compare is a picker, not an error: the base defaults to the default
  // branch and the head is the reader's to choose.
  if (!props.head) {
    return (
      <>
        <PageHeader
          title="Comparing changes"
          description={`Choose two branches to see what changed. ${props.base} is the base.`}
          actions={
            <a class="btn" href={`${base}/branches`}>
              All branches
            </a>
          }
        />
        <section class="card">
          <div class="card__body">
            <form class="form" method="get" action={`${base}/compare`}>
              <div class="field-row">
                <label class="field">
                  <span class="field__label">Base branch</span>
                  <select class="select" name="base">
                    {(props.branches ?? []).map((branch) => (
                      <option value={branch.name} selected={branch.name === props.base}>
                        {branch.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label class="field">
                  <span class="field__label">Compare branch</span>
                  <select class="select" name="head">
                    <option value="">Choose a branch</option>
                    {(props.branches ?? [])
                      .filter((branch) => branch.name !== props.base)
                      .map((branch) => (
                        <option value={branch.name}>{branch.name}</option>
                      ))}
                  </select>
                </label>
              </div>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Compare
                </button>
              </div>
            </form>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Comparing changes"
        description={
          same
            ? "These refs point at the same commit, so there is nothing to compare."
            : props.status === "behind"
              ? `${props.head} is behind ${props.base}: there are no new commits to take.`
              : props.status === "diverged"
                ? `${props.head} has diverged from ${props.base}: showing what it adds on top of the shared commit.`
                : `${props.head} is ${props.ahead} commit${props.ahead === 1 ? "" : "s"} ahead of ${props.base}.`
        }
        actions={
          <a class="btn" href={`${base}/branches`}>
            All branches
          </a>
        }
      />
      <p class="compare-heads">
        <code>{props.base}</code> <span class="muted">...</span> <code>{props.head}</code>
      </p>

      {same || props.ahead === 0 ? null : (
        <section class="card row-gap-lg">
          <div class="card__head">
            <h2 class="card__title">Open a pull request</h2>
            <div class="cluster">
              <span class="muted small">
                From <code>{props.head}</code> into <code>{props.base}</code>
              </span>
            </div>
          </div>
          <div class="card__body">
            <form method="post" action={`${base}/pulls`} class="form">
              <input type="hidden" name="base" value={props.base} />
              <input type="hidden" name="head" value={props.head} />
              <label class="field">
                <span class="field__label">Title</span>
                <input class="input" name="title" required placeholder="What does this change?" />
              </label>
              <label class="field">
                <span class="field__label">Description</span>
                <textarea class="input" name="body" rows={5} placeholder="Why does it change?" />
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Compare &amp; pull request
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {props.commits.length > 0 ? (
        <section class="card">
          <div class="card__head">
            <h2 class="card__title">Commits</h2>
            <div class="cluster">
              <span class="muted small">
                {props.commits.length}{" "}
                {props.commits.length === 1 ? "commit" : "commits"}
              </span>
            </div>
          </div>
          <ul class="list">
            {props.commits.map((commit) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/commit/${commit.sha}`}>
                      {commit.commit.message.split("\n")[0]}
                    </a>
                  </div>
                  <div class="list__meta">
                    {commit.commit.author.name} · {commit.commit.author.date.slice(0, 10)}
                  </div>
                </div>
                <div class="list__end">
                  <code class="sha">{commit.sha.slice(0, 7)}</code>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {props.files.length > 0 ? (
        <section class="card">
          <div class="card__head">
            <h2 class="card__title">Files changed</h2>
            <div class="cluster">
              <span class="muted small">
                {props.files.length} {props.files.length === 1 ? "file" : "files"}
              </span>
            </div>
          </div>
          <ul class="list">
            {props.files.map((file) => (
              <li class="list__row">
                <span
                  class={`pill ${
                    file.status === "added"
                      ? "pill--open"
                      : file.status === "removed"
                        ? "pill--fail"
                        : "pill--warn"
                  }`}
                >
                  {file.status}
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <code>{file.filename}</code>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export function NewRepoPage(props: { viewer: string }) {
  return (
    <FormPage
      title="New repository"
      description="A repository is a set of refs and the policy around them. It belongs to you or to a group."
    >
      <form method="post" action="/new" class="form">
        <label class="field">
          <span class="field__label">Owner</span>
          <input class="input input--narrow" name="owner" value={props.viewer} required />
          <span class="field__hint">Your handle, or a group you can create in.</span>
        </label>
        <label class="field">
          <span class="field__label">Name</span>
          <input class="input input--narrow" name="name" required placeholder="widgets" />
          <span class="field__hint">
            Lowercase letters, digits, dots, dashes and underscores. It becomes the path in
            every clone URL, and it cannot be renamed later.
          </span>
        </label>
        <label class="field">
          <span class="field__label">Description</span>
          <input class="input" name="description" placeholder="What is this for?" />
        </label>
        <label class="check-row">
          <input type="checkbox" name="private" value="1" /> <span>Private</span>
        </label>
        <label class="check-row">
          <input type="checkbox" name="auto_init" value="1" checked /> <span>Add a README</span>
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create repository
          </button>
        </div>
      </form>
    </FormPage>
  );
}

export function ErrorPage(props: { status: number; message: string }) {
  return (
    <PageHeader
      title={String(props.status)}
      description={props.message}
      actions={
        <a class="btn" href="/">
          Back to repositories
        </a>
      }
    />
  );
}

export interface IssueSummary {
  number: number;
  title: string;
  state: string;
  user?: { login: string } | null;
  labels: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  milestone?: { title: string } | null;
  comments: number;
  updated_at: string;
  pull_request?: unknown;
}

export function IssueNav(props: {
  base: string;
  active: "issues" | "labels" | "milestones";
}) {
  const link = (key: "issues" | "labels" | "milestones", label: string, href: string) => {
    const active = props.active === key;
    return (
      <a
        class="subtab"
        href={href}
        aria-current={active ? "page" : undefined}
      >
        {label}
      </a>
    );
  };

  return (
    <nav class="subtabs" aria-label="Issues">
      {link("issues", "Issues", `${props.base}/issues`)}
      {link("labels", "Labels", `${props.base}/labels`)}
      {link("milestones", "Milestones", `${props.base}/milestones`)}
    </nav>
  );
}

export interface IssueFilters {
  label?: string;
  assignee?: string;
  creator?: string;
  milestone?: string;
  sort?: string;
}

/**
 * The list frame both the issue board and the pull request board use. They differ in
 * their columns, not in their rhythm: one table, one header row, one set of responsive
 * column classes.
 */
function RepoBoard(props: { caption: string; head: Child; children: Child }) {
  return (
    <section class="card">
      <div class="card__body card__body--tight">
        <div class="table-scroll">
          <table class="table">
            <caption class="visually-hidden">{props.caption}</caption>
            <thead>{props.head}</thead>
            <tbody>{props.children}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

export function IssueListPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issues: IssueSummary[];
  state: string;
  filters?: IssueFilters;
  labels?: Array<{ name: string }>;
  milestones?: Array<{ number: number; title: string }>;
  canWrite?: boolean;
  /** The list read answered 5xx; the page says so instead of claiming it is empty. */
  recordsFailure?: { message?: string };
}) {
  const base = `/${props.repo.full_name}`;
  const filters = props.filters ?? {};
  const scope = new URLSearchParams();
  if (filters.label) scope.set("labels", filters.label);
  if (filters.assignee) scope.set("assignee", filters.assignee);
  if (filters.creator) scope.set("creator", filters.creator);
  if (filters.milestone) scope.set("milestone", filters.milestone);
  if (filters.sort && filters.sort !== "created") scope.set("sort", filters.sort);
  // `state` is the one parameter the tabs own. Folding it into the shared query made the
  // "Open" tab point back at the closed list and "Closed" carry the parameter twice.
  const href = (state: string) => {
    const params = new URLSearchParams(scope);
    if (state !== "open") params.set("state", state);
    const search = params.toString();
    return `${base}/issues${search ? `?${search}` : ""}`;
  };
  const filtered = Boolean(
    filters.label || filters.assignee || filters.creator || filters.milestone,
  );
  // The rail says what the list can be narrowed by, so the page never offers a filter the
  // API cannot answer. Counts are what this view holds, not a second query.
  const authors = [...new Set(props.issues.map((issue) => issue.user?.login).filter(Boolean))];

  return (
    <>
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <span>Issues</span>
          </h1>
          <p class="lede row-gap">
            Everything {props.state === "closed" ? "closed" : "open"} in this repository, with
            who reported it and who owns it.
          </p>
        </div>
        <div class="cluster">
          {/* The console is a view of the same list, so the switch belongs here and not in
              the masthead: it changes this page, not where you are. */}
          <ViewSwitch />
          {props.canWrite ? (
            <a class="btn btn--primary" href={`${base}/issues/new`}>
              New issue
            </a>
          ) : null}
        </div>
      </div>

      <div class="desk desk--filters">
        <aside class="rail">
          <div class="rail__group">
            <h2 class="rail__title">State</h2>
            <a class="rail__item" href={href("open")} aria-current={props.state === "open" ? "page" : undefined}>
              Open
            </a>
            <a class="rail__item" href={href("closed")} aria-current={props.state === "closed" ? "page" : undefined}>
              Closed
            </a>
          </div>

          {authors.length > 0 ? (
            <div class="rail__group">
              <h2 class="rail__title">Reporter</h2>
              {authors.map((author) => (
                <a
                  class="rail__item"
                  href={`${base}/issues?creator=${encodeURIComponent(author as string)}`}
                  aria-current={filters.creator === author ? "page" : undefined}
                >
                  <Avatar login={author as string} size={20} />
                  {author}
                </a>
              ))}
            </div>
          ) : null}

          {(props.labels ?? []).length > 0 ? (
            <div class="rail__group">
              <h2 class="rail__title">Labels</h2>
              {(props.labels ?? []).slice(0, 8).map((label) => (
                <a
                  class="rail__item"
                  href={`${base}/issues?labels=${encodeURIComponent(label.name)}`}
                  aria-current={filters.label === label.name ? "page" : undefined}
                >
                  {label.name}
                </a>
              ))}
            </div>
          ) : null}

          {(props.milestones ?? []).length > 0 ? (
            <div class="rail__group">
              <h2 class="rail__title">Milestone</h2>
              {(props.milestones ?? []).map((milestone) => (
                <a
                  class="rail__item"
                  href={`${base}/issues?milestone=${milestone.number}`}
                  aria-current={filters.milestone === String(milestone.number) ? "page" : undefined}
                >
                  {milestone.title}
                </a>
              ))}
            </div>
          ) : null}

          {filtered ? (
            <div class="rail__group">
              <a class="rail__item" href={href(props.state)}>
                Clear all filters
              </a>
            </div>
          ) : null}
        </aside>

        <div class="desk__main">
          <div class="cluster filters-bar">
            <div class="seg" role="group" aria-label="Filter by state">
              <a href={href("open")} aria-current={props.state === "open" ? "true" : undefined}>
                Open
              </a>
              <a href={href("closed")} aria-current={props.state === "closed" ? "true" : undefined}>
                Closed
              </a>
            </div>

            <form method="get" action={`${base}/issues`} class="cluster sort-form">
              <input type="hidden" name="state" value={props.state} />
              {filters.label ? <input type="hidden" name="labels" value={filters.label} /> : null}
              {filters.assignee ? (
                <input type="hidden" name="assignee" value={filters.assignee} />
              ) : null}
              {filters.creator ? <input type="hidden" name="creator" value={filters.creator} /> : null}
              {filters.milestone ? (
                <input type="hidden" name="milestone" value={filters.milestone} />
              ) : null}
              <label class="visually-hidden" for="issue-sort">
                Sort
              </label>
              <select class="select" id="issue-sort" name="sort">
                <option value="created" selected={!filters.sort || filters.sort === "created"}>
                  Newest first
                </option>
                <option value="updated" selected={filters.sort === "updated"}>
                  Recently updated
                </option>
                <option value="comments" selected={filters.sort === "comments"}>
                  Most comments
                </option>
              </select>
              <button class="btn btn--sm" type="submit">
                Sort
              </button>
            </form>
          </div>

          {props.recordsFailure ? (
            <div class="notice notice--fail" role="alert">
              The issues could not be read. {props.recordsFailure.message ?? "Try again."}
            </div>
          ) : props.issues.length === 0 ? (
            <section class="card">
              <div class="card__body">
                <Empty>No issues match this view.</Empty>
              </div>
            </section>
          ) : (
            <section class="card">
              <ul class="list">
                {props.issues.map((issue) => (
                  <li class="list__row">
                    <span
                      class={
                        issue.state === "open"
                          ? "state state--open state__icon"
                          : "state state--shut state__icon"
                      }
                      aria-label={issue.state === "open" ? "Open" : "Closed"}
                    >
                      <Icon name={issue.state === "open" ? "open" : "shut"} size={24} />
                    </span>
                    <div class="list__main">
                      <div class="list__title">
                        <a href={`${base}/issues/${issue.number}`}>{issue.title}</a>
                      </div>
                      <div class="list__meta">
                        {issue.labels.map((label) => (
                          <span class="lbl" style={labelStyle(label.color)}>
                            {label.name}
                          </span>
                        ))}
                        <span>
                          #{issue.number} updated <RelativeTime value={issue.updated_at} /> by{" "}
                          {issue.user?.login ?? "unknown"}
                        </span>
                      </div>
                    </div>
                    <div class="list__end">
                      <Icon name="comment" size={18} />
                      <span class="num">{issue.comments}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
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
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <a href={`/${props.repo.full_name}`}>{props.repo.full_name}</a>
            <span class="crumbs__sep">/</span>
            <span>#{props.issue.number}</span>
          </h1>
          <p class="lede row-gap">{props.issue.title}</p>
          <div class="cluster row-gap">
            <span class={open ? "state state--open" : "state state--shut"}>
              <span class="dot"></span>
              {open ? "Open" : "Closed"}
            </span>
            <span class="muted small">
              {props.issue.user?.login ?? "unknown"} opened{" "}
              <RelativeTime value={props.issue.created_at} />
            </span>
          </div>
        </div>
        <div class="cluster">
          {props.viewer ? (
            <a class="btn" href={`${base}/issues/${props.issue.number}/edit`}>
              Edit
            </a>
          ) : null}
          {props.viewer ? (
            <form method="post" action={`${base}/issues/${props.issue.number}/state`}>
              <input type="hidden" name="state" value={open ? "closed" : "open"} />
              <button class="btn" type="submit">
                {open ? "Close issue" : "Reopen issue"}
              </button>
            </form>
          ) : null}
        </div>
      </div>

      <div class="desk desk--two">
        <div class="desk__main">
          <div class="timeline">
            <article class="timeline__item">
              <Avatar login={props.issue.user?.login ?? "unknown"} size={32} />
              <div class="timeline__body">
                <div class="timeline__head">
                  <b>{props.issue.user?.login ?? "unknown"}</b>
                  opened <RelativeTime value={props.issue.created_at} />
                </div>
                <div class="timeline__text prose">
                  <Markdown source={props.issue.body || "_No description provided._"} />
                </div>
              </div>
            </article>

            {props.comments.map((comment) => (
              <article class="timeline__item">
                <Avatar login={comment.user?.login ?? "unknown"} size={32} />
                <div class="timeline__body">
                  <div class="timeline__head">
                    <b>{comment.user?.login ?? "unknown"}</b>
                    commented <RelativeTime value={comment.created_at} />
                  </div>
                  <div class="timeline__text prose">
                    <Markdown source={comment.body} />
                  </div>
                </div>
              </article>
            ))}
          </div>

          {props.viewer ? (
            <form
              class="form card"
              method="post"
              action={`${base}/issues/${props.issue.number}/comments`}
            >
              <div class="card__head">
                <span class="card__title">Add a comment</span>
              </div>
              <div class="card__body">
                <div class="field">
                  <label class="field__label" for="issue-comment">
                    Comment
                  </label>
                  <textarea
                    class="input"
                    id="issue-comment"
                    name="body"
                    rows={6}
                    required
                    placeholder="Leave a comment"
                  />
                </div>
                <div class="form__actions row-gap">
                  <button class="btn btn--primary" type="submit">
                    Comment
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <p class="muted">
              <a href="/login">Sign in</a> to comment.
            </p>
          )}
        </div>

        <aside class="desk__facts facts">
          <div class="facts__block">
            <h2 class="facts__title">Labels</h2>
            {props.issue.labels.length === 0 ? (
              <p class="small muted">None yet.</p>
            ) : (
              <div class="cluster row-gap">
                {props.issue.labels.map((label) => (
                  <span class="lbl" style={labelStyle(label.color)}>
                    {label.name}
                  </span>
                ))}
              </div>
            )}
            {props.viewer ? (
              <form method="post" action={`${base}/issues/${props.issue.number}/labels`} class="stack row-gap">
                <label class="visually-hidden" for="issue-labels">
                  Labels to add
                </label>
                <input class="input" id="issue-labels" name="labels" placeholder="bug, ui" />
                <button class="btn btn--sm" type="submit">
                  Add labels
                </button>
              </form>
            ) : null}
          </div>

          <div class="facts__block">
            <h2 class="facts__title">Reporter</h2>
            <a class="facts__link" href={`/users/${props.issue.user?.login ?? "unknown"}`}>
              {props.issue.user?.login ?? "unknown"}
            </a>
          </div>

          <div class="facts__block">
            <h2 class="facts__title">Assignees</h2>
            {props.issue.assignees.length === 0 ? (
              <p class="small muted">No one assigned.</p>
            ) : (
              <ul class="stack stack--tight">
                {props.issue.assignees.map((assignee) => (
                  <li class="cluster">
                    <Avatar login={assignee.login} size={20} />
                    {assignee.login}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {props.issue.milestone ? (
            <div class="facts__block">
              <h2 class="facts__title">Milestone</h2>
              <p class="small">{props.issue.milestone.title}</p>
            </div>
          ) : null}
        </aside>
      </div>
    </>
  );
}

export function IssueEditPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issue: IssueSummary & {
    body: string;
    assignees: Array<{ login: string }>;
    milestone?: { number?: number; title: string } | null;
  };
  milestones: Array<{ number: number; title: string }>;
}) {
  const base = `/${props.repo.full_name}`;

  return (
    <FormPage
      title={`Edit issue #${props.issue.number}`}
      description={`Opened in ${props.repo.full_name}. Changing the state here is the same write as closing it from the issue.`}
    >
      <form method="post" action={`${base}/issues/${props.issue.number}/edit`} class="form">
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="title" value={props.issue.title} required />
        </label>
        <label class="field">
          <span class="field__label">Description</span>
          <textarea class="input" name="body" rows={10}>
            {props.issue.body}
          </textarea>
        </label>
        <div class="field-row">
          <label class="field">
            <span class="field__label">Labels</span>
            <input
              class="input"
              name="labels"
              value={props.issue.labels.map((label) => label.name).join(", ")}
              placeholder="bug, ui"
            />
          </label>
          <label class="field">
            <span class="field__label">Assignees</span>
            <input
              class="input"
              name="assignees"
              value={props.issue.assignees.map((assignee) => assignee.login).join(", ")}
              placeholder="octocat"
            />
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span class="field__label">Milestone</span>
            <select class="select" name="milestone">
              <option value="" selected={!props.issue.milestone}>
                No milestone
              </option>
              {props.milestones.map((milestone) => (
                <option
                  value={String(milestone.number)}
                  selected={props.issue.milestone?.title === milestone.title}
                >
                  {milestone.title}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            <span class="field__label">State</span>
            <select class="select" name="state">
              <option value="open" selected={props.issue.state === "open"}>
                Open
              </option>
              <option value="closed" selected={props.issue.state === "closed"}>
                Closed
              </option>
            </select>
          </label>
        </div>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Save changes
          </button>
          <a class="btn btn--quiet" href={`${base}/issues/${props.issue.number}`}>
            Cancel
          </a>
        </div>
      </form>
    </FormPage>
  );
}

export function LabelsPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  labels: Array<{ name: string; color: string; description?: string | null }>;
  canWrite: boolean;
}) {
  const base = `/${props.repo.full_name}`;

  return (
    <>
      <IssueNav base={base} active="labels" />
      <PageHeader
        title="Labels"
        description="Labels are how a repository names its work. They appear on issues and pull requests."
      />
      {props.canWrite ? (
        <details class="panel">
          <summary class="btn">New label</summary>
          <form method="post" action={`${base}/labels`} class="form">
            <label class="field">
              <span class="field__label">Name</span>
              <input class="input" name="name" required placeholder="needs-triage" />
            </label>
            <label class="field">
              <span class="field__label">Colour</span>
              <input class="input mono" name="color" placeholder="d73a4a" pattern="#?[0-9a-fA-F]{6}" />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <input class="input" name="description" placeholder="What this label means" />
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Create label
              </button>
            </div>
          </form>
        </details>
      ) : null}
      {props.labels.length === 0 ? (
        <Empty>No labels yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.labels.map((label) => (
              <li class="list__row">
                <span class="lbl" style={labelStyle(label.color)}>
                  {label.name}
                </span>
                <div class="list__main">
                  {label.description ? (
                    <div class="list__meta">{label.description}</div>
                  ) : null}
                </div>
                {props.canWrite ? (
                  <div class="list__end">
                    <details class="inline-panel">
                      <summary class="btn btn--sm">Edit</summary>
                      <form method="post" action={`${base}/labels/update`} class="form">
                        <input type="hidden" name="original" value={label.name} />
                        <label class="field">
                          <span class="field__label">Name</span>
                          <input class="input" name="name" value={label.name} required />
                        </label>
                        <label class="field">
                          <span class="field__label">Colour</span>
                          <input class="input mono" name="color" value={label.color} pattern="#?[0-9a-fA-F]{6}" />
                        </label>
                        <label class="field">
                          <span class="field__label">Description</span>
                          <input class="input" name="description" value={label.description ?? ""} />
                        </label>
                        <div class="form__actions">
                          <button class="btn btn--primary" type="submit">
                            Save label
                          </button>
                        </div>
                      </form>
                    </details>
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`${base}/labels/delete?name=${encodeURIComponent(label.name)}`}
                    >
                      Delete {label.name}…
                    </a>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export interface MilestoneSummary {
  number: number;
  title: string;
  description?: string | null;
  state: string;
  due_on?: string | null;
  open_issues: number;
  closed_issues: number;
}

export function MilestonesPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  milestones: MilestoneSummary[];
  state: string;
  canWrite: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const tab = (state: string, label: string) => (
    <a
      href={`${base}/milestones?state=${state}`}
      aria-current={props.state === state ? "true" : undefined}
    >
      {label}
    </a>
  );

  return (
    <>
      <IssueNav base={base} active="milestones" />
      <PageHeader
        title="Milestones"
        description="A milestone groups issues towards a date or a release."
      />
      <div class="cluster filters-bar">
        <div class="seg" role="group" aria-label="Filter by state">
          {tab("open", "Open")}
          {tab("closed", "Closed")}
        </div>
      </div>
      {props.canWrite ? (
        <details class="panel">
          <summary class="btn">New milestone</summary>
          <form method="post" action={`${base}/milestones`} class="form">
            <label class="field">
              <span class="field__label">Title</span>
              <input class="input" name="title" required placeholder="v1.0" />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea class="input" name="description" rows={3} placeholder="What ships in this one?" />
            </label>
            <label class="field">
              <span class="field__label">Due date</span>
              <input class="input" name="due_on" type="date" />
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Create milestone
              </button>
            </div>
          </form>
        </details>
      ) : null}
      {props.milestones.length === 0 ? (
        <Empty>No {props.state} milestones.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.milestones.map((milestone) => {
              const total = milestone.open_issues + milestone.closed_issues;
              const percent = total === 0 ? 0 : Math.round((milestone.closed_issues / total) * 100);
              return (
                <li class="list__row">
                  <div class="list__main">
                    <div class="list__title">
                      <a href={`${base}/issues?milestone=${milestone.number}`}>
                        {milestone.title}
                      </a>
                    </div>
                    {milestone.description ? (
                      <div class="list__meta">{milestone.description}</div>
                    ) : null}
                    <div class="list__meta">
                      <span>
                        {milestone.due_on ? (
                          <>
                            Due <RelativeTime value={milestone.due_on} />
                          </>
                        ) : (
                          "No due date"
                        )}
                      </span>
                      <span>{percent}% complete</span>
                      <span>
                        {milestone.open_issues} open, {milestone.closed_issues} closed
                      </span>
                    </div>
                    <div
                      class="bar"
                      role="progressbar"
                      aria-valuenow={percent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <span style={`width: ${percent}%`} />
                    </div>
                  </div>
                  <div class="list__end">
                    <span
                      class={milestone.state === "open" ? "pill pill--open" : "pill pill--shut"}
                    >
                      {milestone.state}
                    </span>
                    {props.canWrite ? (
                      <form
                        method="post"
                        action={`${base}/milestones/${milestone.number}/${milestone.state === "open" ? "close" : "reopen"}`}
                      >
                        <button class="btn" type="submit">
                          {milestone.state === "open" ? "Close milestone" : "Reopen milestone"}
                        </button>
                      </form>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

export function NewIssuePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  milestones?: Array<{ number: number; title: string }>;
}) {
  return (
    <FormPage
      title="New issue"
      description={`Opened in ${props.repo.full_name}. Anyone who can read the repository can read it.`}
    >
      <form method="post" action={`/${props.repo.full_name}/issues`} class="form">
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="title" required placeholder="Something is wrong" />
        </label>
        <label class="field">
          <span class="field__label">Description</span>
          <textarea class="input" name="body" rows={10} placeholder="What happened?" />
          <span class="field__hint">
            Markdown. Code in fences, and a blank line between paragraphs.
          </span>
        </label>
        <div class="field-row">
          <label class="field">
            <span class="field__label">Labels</span>
            <input class="input" name="labels" placeholder="bug, ui" />
          </label>
          <label class="field">
            <span class="field__label">Assignees</span>
            <input class="input" name="assignees" placeholder="octocat" />
          </label>
        </div>
        {props.milestones && props.milestones.length > 0 ? (
          <label class="field">
            <span class="field__label">Milestone</span>
            <select class="select select--narrow" name="milestone">
              <option value="">No milestone</option>
              {props.milestones.map((milestone) => (
                <option value={String(milestone.number)}>{milestone.title}</option>
              ))}
            </select>
          </label>
        ) : null}
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create issue
          </button>
        </div>
      </form>
    </FormPage>
  );
}

export interface PullSummary {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  user?: { login: string } | null;
  /** `label` is `owner:branch` for a head in another repository, `branch` otherwise. */
  head: { ref: string; sha: string; label?: string; repo?: { full_name: string } | null };
  base: { ref: string; sha: string };
  mergeable?: boolean | null;
  mergeable_state?: string;
  merged_at?: string | null;
  created_at: string;
  updated_at: string;
  labels?: Array<{ name: string; color?: string }>;
  assignees?: Array<{ login: string }>;
  requested_reviewers?: Array<{ login: string }>;
  comments?: number;
}

export function PullListPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pulls: PullSummary[];
  state: string;
  /** The list read answered 5xx; the page says so instead of claiming it is empty. */
  recordsFailure?: { message?: string };
}) {
  const base = `/${props.repo.full_name}`;
  const href = (state: string) => `${base}/pulls${state === "open" ? "" : "?state=closed"}`;

  return (
    <>
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <span>Pull requests</span>
          </h1>
          <p class="lede row-gap">
            Proposals waiting on review, and the ones that already landed.
          </p>
        </div>
        <div class="cluster">
          <ViewSwitch />
          <a class="btn" href={`${base}/merge-queue`}>
            Merge queue
          </a>
          <a class="btn btn--primary" href={`${base}/pulls/new`}>
            New pull request
          </a>
        </div>
      </div>

      <div class="cluster filters-bar">
        <div class="seg" role="group" aria-label="Filter by state">
          <a href={href("open")} aria-current={props.state === "open" ? "true" : undefined}>
            Open
          </a>
          <a href={href("closed")} aria-current={props.state === "closed" ? "true" : undefined}>
            Closed
          </a>
        </div>
      </div>

      {props.recordsFailure ? (
        <div class="notice notice--fail" role="alert">
          The pull requests could not be read. {props.recordsFailure.message ?? "Try again."}
        </div>
      ) : props.pulls.length === 0 ? (
        <section class="card">
          <div class="card__body">
            <Empty>No pull requests match this view.</Empty>
          </div>
        </section>
      ) : (
        <section class="card">
          <ul class="list">
            {props.pulls.map((pull) => {
              const merged = pull.merged_at != null || pull.state === "merged";
              const author = pull.user?.login ?? "unknown";
              const reviewers = pull.requested_reviewers ?? [];
              return (
                <li class="list__row">
                  <span
                    class={
                      merged
                        ? "state state--merged state__icon"
                        : pull.state === "open"
                          ? "state state--open state__icon"
                          : "state state--shut state__icon"
                    }
                    aria-label={merged ? "Merged" : pull.state}
                  >
                    <Icon name={merged ? "merged" : pull.state === "open" ? "open" : "shut"} size={24} />
                  </span>
                  <div class="list__main">
                    <div class="list__title">
                      <a href={`${base}/pull/${pull.number}`}>{pull.title}</a>
                      {pull.draft ? <span class="lbl">draft</span> : null}
                    </div>
                    <div class="list__meta">
                      {(pull.labels ?? []).map((label) => (
                        <span
                          class="lbl"
                          style={labelStyle(label.color)}
                        >
                          {label.name}
                        </span>
                      ))}
                      <span>
                        #{pull.number} <code>{pull.head.ref}</code> into <code>{pull.base.ref}</code>,
                        updated <RelativeTime value={pull.updated_at} /> by {author}
                      </span>
                    </div>
                  </div>
                  <div class="list__end">
                    <Icon name="comment" size={18} />
                    <span class="num">{reviewers.length}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

export function NewPullPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  branches: Array<{ name: string }>;
}) {
  return (
    <FormPage
      title="New pull request"
      description={`From a branch in ${props.repo.full_name} into another. The reviews it needs are decided by the base branch.`}
    >
      <form method="post" action={`/${props.repo.full_name}/pulls`} class="form">
        <div class="field-row">
          <label class="field">
            <span class="field__label">Base branch</span>
            <select class="select" name="base">
              {props.branches.map((branch) => (
                <option value={branch.name} selected={branch.name === props.repo.default_branch}>
                  {branch.name}
                </option>
              ))}
            </select>
            <span class="field__hint">What the change lands on.</span>
          </label>
          <label class="field">
            <span class="field__label">Compare branch</span>
            <select class="select" name="head">
              {props.branches.map((branch) => (
                <option value={branch.name} selected={branch.name !== props.repo.default_branch}>
                  {branch.name}
                </option>
              ))}
            </select>
            <span class="field__hint">What it adds.</span>
          </label>
        </div>
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="title" required placeholder="Add a feature" />
        </label>
        <label class="field">
          <span class="field__label">Description</span>
          <textarea class="input" name="body" rows={8} placeholder="What does this change?" />
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create pull request
          </button>
        </div>
      </form>
    </FormPage>
  );
}

/**
 * One requirement of a pull request, as `/pulls/:number/requirements` states it (0034).
 *
 * `viewerCanApproveAs` is the API's answer to "may this session choose this capacity":
 * the merge box shows every requirement, but only an eligible one can be picked in the
 * "Approving as" selector (0030).
 */
export interface RequirementRow {
  /** `floor` or `rule:<id>`: the value a review carries as its capacity. */
  key: string;
  kind: "floor" | "rule";
  mode?: string;
  label: string;
  path?: string;
  need: number;
  have: number;
  optional: boolean;
  blocking?: boolean;
  satisfied: boolean;
  approvers?: Array<{ kind: "user" | "team"; subject: string }>;
  satisfiedBy?: string[];
  viewerCanApproveAs?: boolean;
}

/** Who a requirement accepts an approval from, in words a reader can act on. */
function requirementAudience(
  requirement: RequirementRow,
  teams?: Array<{ id: string; name: string }>,
): string {
  const approvers = requirement.approvers ?? [];
  if (approvers.length === 0) return "any signed-in reviewer";
  return approvers
    .map((approver) => {
      if (approver.kind !== "team") return `@${approver.subject}`;
      // The rule stores a team id; the page has the roster's names from the same API.
      const name = teams?.find((team) => team.id === approver.subject)?.name;
      return `the ${name ?? approver.subject} team`;
    })
    .join(", ");
}

function RequirementList(props: {
  requirements: RequirementRow[];
  teams?: Array<{ id: string; name: string }>;
}) {
  if (props.requirements.length === 0) return null;
  return (
    <ul class="requirement-list">
      {props.requirements.map((requirement) => (
        <li class={requirement.satisfied ? "requirement met" : "requirement"}>
          <span class="visually-hidden">
            {requirement.satisfied
              ? "met: "
              : requirement.optional
                ? "optional, not met: "
                : "not met: "}
          </span>
          <span aria-hidden="true">{requirement.satisfied ? "✓" : "○"}</span>
          <div>
            <div>
              {requirement.label}
              {requirement.path ? (
                <>
                  {" "}
                  <code>{requirement.path}</code>
                </>
              ) : null}
              {requirement.optional ? <span class="pill">Optional</span> : null}
              {!requirement.satisfied ? <span class="pill">Unmet</span> : null}
            </div>
            <div class="muted">
              {requirement.satisfied
                ? `${requirement.have} of ${requirement.need} approving ${
                    requirement.need === 1 ? "review" : "reviews"
                  }`
                : `${requirement.have} of ${requirement.need} approving ${
                    requirement.need === 1 ? "review" : "reviews"
                  }${requirement.optional ? " — does not block" : ""}`}
            </div>
            <div class="muted">
              {(requirement.approvers ?? []).length > 0 || requirement.kind === "floor"
                ? `Can approve: ${requirementAudience(requirement, props.teams)}`
                : null}
            </div>
            <div class="muted">
              {(requirement.satisfiedBy ?? []).length > 0
                ? `Counted: ${(requirement.satisfiedBy ?? []).map((login) => `@${login}`).join(", ")}`
                : "Counted: nobody yet"}
            </div>
          </div>
        </li>
      ))}
    </ul>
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
  reviewers?: Array<{ login: string }>;
  reviewerTeams?: Array<{ name: string; html_url: string }>;
  teams?: Array<{ id: string; name: string }>;
  mergeable: boolean;
  mergeMessage: string;
  requirements?: RequirementRow[];
  /** Whether the per-path rule set answered, rather than legacy branch protection. */
  requirementsConfigured?: boolean;
  /** The proposal this pull request came from, when its head is `pr/<owner>/…` (0050). */
  proposal?: { owner: string; draft: boolean; canManage: boolean } | null;
  checks?: Array<{
    name: string;
    status: string;
    conclusion: string | null;
    details_url: string | null;
  }>;
  statuses?: Array<{
    context: string;
    state: string;
    description: string | null;
    target_url: string | null;
  }>;
  diff?: string;
  queue?: { state: string; error?: string | null };
}) {
  const base = `/${props.repo.full_name}`;
  const open = props.pull.state === "open";
  const checkRows = [
    ...(props.checks ?? []).map((check) => ({
      name: check.name,
      state:
        check.status !== "completed"
          ? "pending"
          : check.conclusion === "success" || check.conclusion === "skipped"
            ? "success"
            : check.conclusion === "neutral"
              ? "neutral"
              : "failure",
      detail: check.conclusion ?? check.status.replace("_", " "),
      href: check.details_url,
    })),
    ...(props.statuses ?? []).map((entry) => ({
      name: entry.context,
      state:
        entry.state === "success" ? "success" : entry.state === "pending" ? "pending" : "failure",
      detail: entry.description ?? entry.state,
      href: entry.target_url,
    })),
  ];
  const merged = props.pull.state === "merged";
  /**
   * The capacities this viewer may choose between (0030). The floor is shown in the merge
   * box but is not a choice: a review that satisfies a rule counts toward the floor as
   * well (0036), so picking it changes nothing.
   */
  const capacities =
    props.requirementsConfigured === true
      ? (props.requirements ?? []).filter(
          (requirement) =>
            requirement.kind !== "floor" && requirement.viewerCanApproveAs === true,
        )
      : [];
  /**
   * A requirement's label is derived, and two rules for one approver on one path derive
   * the same words (0031). The key is still distinct, so the choice works; the path is
   * what makes the two options tell apart for the person choosing.
   */
  const capacityLabel = (capacity: RequirementRow): string => {
    const repeated =
      capacities.filter((other) => other.label === capacity.label).length > 1;
    return repeated && capacity.path
      ? `${capacity.label} (${capacity.path})`
      : capacity.label;
  };

  return (
    <>
      <div class="page__head">
        <div>
          <h1 class="crumbs crumbs--lg">
            <a href={`/${props.repo.full_name}`}>{props.repo.full_name}</a>
            <span class="crumbs__sep">/</span>
            <span>#{props.pull.number}</span>
          </h1>
          <p class="lede row-gap">{props.pull.title}</p>
          <div class="cluster row-gap">
            <span
              class={
                merged
                  ? "state state--merged"
                  : open
                    ? "state state--open"
                    : "state state--shut"
              }
            >
              <span class="dot"></span>
              {merged ? "Merged" : open ? "Open" : "Closed"}
            </span>
            {props.pull.draft ? <span class="pill">Draft</span> : null}
            <span class="muted small">
              {props.pull.user?.login ?? "unknown"} opened{" "}
              <RelativeTime value={props.pull.created_at} />
            </span>
          </div>
        </div>
        <div class="cluster">
          <a class="btn" href={`${base}/pull/${props.pull.number}/files`}>
            Changed files
          </a>
        </div>
      </div>

      <p class="lede">
        Merge <code>{props.pull.head.label ?? props.pull.head.ref}</code> into{" "}
        <code>{props.pull.base.ref}</code>
        {props.pull.head.repo && props.pull.head.repo.full_name !== props.repo.full_name ? (
          // A head in another repository is the fact a reviewer needs before anything else:
          // the branch they are reading does not exist in this repository.
          <>
            {" "}from <a href={`/${props.pull.head.repo.full_name}`}>{props.pull.head.repo.full_name}</a>
          </>
        ) : null}
      </p>

      <div class="desk desk--two">
        <div class="desk__main">
          <div class="timeline">
            <article class="timeline__item">
              <Avatar login={props.pull.user?.login ?? "unknown"} size={32} />
              <div class="timeline__body">
                <div class="timeline__head">
                  <b>{props.pull.user?.login ?? "unknown"}</b>
                  opened <RelativeTime value={props.pull.created_at} />
                </div>
                <div class="timeline__text prose">
                  <Markdown source={props.pull.body || "_No description provided._"} />
                </div>
              </div>
            </article>
          </div>

          <section class="card">
            <div class="card__head">
              <span class="card__title">Changed files</span>
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/pull/${props.pull.number}/files`}>
                  View changed files
                </a>
              </div>
            </div>
            <ul class="list">
              {props.files.map((file) => (
                <li class="list__row">
                  <span class={"list__icon status-" + file.status}>
                    <Icon name="file" size={19} />
                  </span>
                  <div class="list__main">
                    <div class="list__title">
                      <code>{file.filename}</code>
                    </div>
                  </div>
                  <div class="list__end">
                    <span class="muted">
                      <span class="diff-add">+{file.additions}</span>{" "}
                      <span class="diff-del">−{file.deletions}</span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section class="card">
            <div class="card__head">
              <span class="card__title">Diff</span>
            </div>
            <DiffView
              text={props.diff}
              empty="This pull request has no diff to show: nothing changed, or it could not be read."
            />
          </section>

          <div class="timeline">
            {props.reviews.map((review) => (
              <article class="timeline__item">
                <Avatar login={review.user?.login ?? "unknown"} size={32} />
                <div class="timeline__body">
                  <div class="timeline__head">
                    <b>{review.user?.login ?? "unknown"}</b>
                    <span class={`state ${review.state === "APPROVED" ? "state--open" : review.state === "CHANGES_REQUESTED" ? "state--fail" : "state--shut"}`}>
                      {review.state.toLowerCase()}
                    </span>
                    <RelativeTime value={review.submitted_at} />
                  </div>
                  {review.body ? (
                    <div class="timeline__text prose">
                      <Markdown source={review.body} />
                    </div>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
          {props.reviews.length === 0 ? <p class="muted">No reviews yet.</p> : null}

          {props.comments.length > 0 ? (
            <div class="timeline">
              {props.comments.map((comment) => (
                <article class="timeline__item">
                  <Avatar login={comment.user?.login ?? "unknown"} size={32} />
                  <div class="timeline__body">
                    <div class="timeline__head">
                      <b>{comment.user?.login ?? "unknown"}</b>
                      <code>{comment.path}{comment.line ? `:${comment.line}` : ""}</code>
                      <RelativeTime value={comment.created_at} />
                    </div>
                    <div class="timeline__text prose">
                      <Markdown source={comment.body} />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : null}

          {props.viewer && open ? (
            <form
              class="form card"
              method="post"
              action={`${base}/pull/${props.pull.number}/reviews`}
            >
              <div class="card__head">
                <span class="card__title">Leave a review</span>
              </div>
              <div class="card__body">
              <div class="field">
                <label class="field__label" for="review-body">
                  Review
                </label>
                <textarea
                  class="input"
                  id="review-body"
                  name="body"
                  rows={5}
                  placeholder="Explain your review"
                />
              </div>
              {capacities.length > 0 ? (
                <>
                  {capacities.length > 1 ? (
                    <label>
                      Approving as
                      <select name="capacity">
                        {capacities.map((capacity) => (
                          <option value={capacity.key}>{capacityLabel(capacity)}</option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <input type="hidden" name="capacity" value={capacities[0]?.key} />
                  )}
                  <p class="hint">
                    One approval answers one requirement (0030). The approval still counts
                    toward the floor.
                  </p>
                </>
              ) : null}
              <div class="form__actions row-gap">
                <button class="btn" name="event" value="COMMENT" type="submit">
                  Comment
                </button>
                <button class="btn btn--primary" name="event" value="APPROVE" type="submit">
                  Approve
                </button>
                <button
                  class="btn"
                  name="event"
                  value="REQUEST_CHANGES"
                  type="submit"
                >
                  Request changes
                </button>
              </div>
              {/* 0035: authorship is not a review gate, so the author may approve too. */}
              {props.viewer === props.pull.user?.login ? (
                <p class="muted">Your own approval counts like anyone else's.</p>
              ) : null}
              </div>
            </form>
          ) : null}
        </div>

        <aside class="desk__facts facts">
          {props.proposal ? (
            <section>
              <h2 class="facts__title">Proposal</h2>
              <ul class="stack stack--tight">
                <li class="cluster">
                  <Avatar login={props.proposal.owner} />
                  <a href={`/users/${props.proposal.owner}`}>@{props.proposal.owner}</a>
                  <span class="muted">owns {props.pull.head.ref}</span>
                </li>
              </ul>
              <p class="muted">
                A proposal is one branch and one pull request (0054).{" "}
                {props.proposal.draft
                  ? "A draft asks nobody for review until it is ready."
                  : "Ready for review: the approvers of its requirements are asked to look."}
              </p>
              {props.proposal.canManage && open ? (
                <form
                  method="post"
                  action={`/repos/${props.repo.full_name}/proposals/${props.pull.number}`}
                >
                  <input
                    type="hidden"
                    name="draft"
                    value={props.proposal.draft ? "0" : "1"}
                  />
                  <button class="btn" type="submit">
                    {props.proposal.draft ? "Mark ready for review" : "Convert to draft"}
                  </button>
                </form>
              ) : null}
            </section>
          ) : null}

          <h2 class="facts__title">Reviewers</h2>
          {(props.reviewers ?? []).length === 0 && (props.reviewerTeams ?? []).length === 0 ? (
            <p class="muted">No reviews requested yet.</p>
          ) : (
            <ul class="stack stack--tight">
              {(props.reviewers ?? []).map((reviewer) => (
                <li class="cluster">
                  <Avatar login={reviewer.login} />
                  <a href={`/users/${reviewer.login}`}>{reviewer.login}</a>
                  <span class="muted">awaiting review</span>
                </li>
              ))}
              {(props.reviewerTeams ?? []).map((team) => (
                <li class="cluster">
                  <a href={team.html_url}>{team.name}</a>
                  <span class="muted">team awaiting review</span>
                </li>
              ))}
            </ul>
          )}
          {props.viewer && open ? (
            <form
              method="post"
              action={`${base}/pull/${props.pull.number}/reviewers`}
              class="stack stack--tight"
            >
              <label>
                People
                <input name="reviewers" placeholder="octocat, hubot" />
              </label>
              {props.teams && props.teams.length > 0 ? (
                <label>
                  Team
                  <select name="team_reviewer">
                    <option value="">—</option>
                    {props.teams.map((team) => (
                      <option value={team.id}>{team.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <button class="btn" type="submit">
                Request review
              </button>
            </form>
          ) : null}

          {checkRows.length > 0 ? (
            <>
              <h2 class="facts__title">Checks</h2>
              <div class="checks">
                {checkRows.map((row) => (
                  <div class={`check ${row.state}`}>
                    <span class="visually-hidden">{row.state}: </span>
                    <span aria-hidden="true">
                      {row.state === "success"
                        ? "✓"
                        : row.state === "pending"
                          ? "○"
                          : row.state === "neutral"
                            ? "–"
                            : "✕"}
                    </span>
                    {row.href ? (
                      <a class="check__name" href={row.href} rel="noopener noreferrer">
                        {row.name}
                      </a>
                    ) : (
                      <span class="check__name">{row.name}</span>
                    )}
                    <span class="check__end">{row.detail}</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}

          <h2 class="facts__title">Merge</h2>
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
              <RequirementList requirements={props.requirements ?? []} teams={props.teams} />
              {props.queue ? (
                <div class="merge-queue-state">
                  <p class="muted">
                    Merge queue: <strong>{props.queue.state}</strong>
                    {props.queue.error ? ` · ${props.queue.error}` : ""}
                  </p>
                  {props.queue.state === "queued" || props.queue.state === "failed" ? (
                    <form method="post" action={`${base}/pull/${props.pull.number}/dequeue`}>
                      <button class="btn" type="submit">Remove from queue</button>
                    </form>
                  ) : null}
                </div>
              ) : (
                <form method="post" action={`${base}/pull/${props.pull.number}/enqueue`}>
                  <input type="hidden" name="sha" value={props.pull.head.sha} />
                  <button class="btn" type="submit" disabled={!props.mergeable}>
                    Add to merge queue
                  </button>
                </form>
              )}
              <form method="post" action={`${base}/pull/${props.pull.number}/merge`}>
                <input type="hidden" name="merge_method" value="squash" />
                <button class="btn btn--primary" type="submit" disabled={!props.mergeable}>
                  Squash and merge
                </button>
              </form>
              <form method="post" action={`${base}/pull/${props.pull.number}/state`}>
                <input type="hidden" name="state" value="closed" />
                <button class="btn" type="submit">Close pull request</button>
              </form>
            </>
          ) : (
            <p class="muted"><a href="/login">Sign in</a> to merge.</p>
          )}

          <h2 class="facts__title">Commits</h2>
          <p class="muted">{props.pull.head.sha.slice(0, 7)} → {props.pull.base.sha.slice(0, 7)}</p>
        </aside>
      </div>
    </>
  );
}

export function PullFilesPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pull: { number: number; title: string; state: string };
  files: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
  }>;
  /** The API refused the read, which is not the same as a diff with no files in it. */
  refused?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const additions = props.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = props.files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <>
      <PageHeader
        title={`Changed files #${props.pull.number}`}
        description={`${props.pull.title} · ${props.files.length} ${
          props.files.length === 1 ? "file" : "files"
        } changed · +${additions} −${deletions}`}
        actions={
          <a class="btn" href={`${base}/pull/${props.pull.number}`}>
            Back to pull request
          </a>
        }
      />

      {props.refused ? (
        <Empty>
          This diff cannot be read from {props.repo.full_name}: the head branch is in another
          repository. Fetch both and run <code>git diff</code>.
        </Empty>
      ) : props.files.length === 0 ? (
        <Empty>This pull request changes no files.</Empty>
      ) : (
        props.files.map((file) => {
          const parsed = file.patch ? parseUnifiedDiff(file.patch) : [];
          return (
            <section class="card row-gap-lg">
              <DiffFileView
                status={file.status}
                path={file.filename}
                additions={file.additions}
                deletions={file.deletions}
                lines={parsed[0]?.lines ?? []}
                // The API omits `patch` for binary and oversized files; an empty box would
                // read as "no change" rather than "nothing to show here".
                empty="No text diff: this file is binary, or its patch is too large to show."
              />
            </section>
          );
        })
      )}
    </>
  );
}

export function MergeQueuePage(props: {
  repo: RepoSummary & { full_name: string };
  entries: Array<{
    pull_number: number;
    state: string;
    head_sha: string;
    enqueued_at: string;
    error?: string | null;
    merge_commit_sha?: string | null;
  }>;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title="Merge queue"
        actions={
          <a class="btn" href={`${base}/pulls`}>
            Pull requests
          </a>
        }
      />
      {props.entries.length === 0 ? (
        <Empty>Nothing is queued.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.entries.map((entry) => (
              <li class="list__row">
                <span
                  class={`state ${entry.state === "failed" ? "state--fail" : "state--open"} state__icon`}
                  aria-hidden="true"
                >
                  <Icon name={entry.state === "failed" ? "x" : "clock"} size={20} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/pull/${entry.pull_number}`}>#{entry.pull_number}</a>
                  </div>
                  <div class="list__meta">
                    <span
                      class={`pill ${entry.state === "failed" ? "pill--fail" : "pill--open"}`}
                    >
                      {entry.state}
                    </span>
                    <RelativeTime value={entry.enqueued_at} />
                    {entry.error ? <span>{entry.error}</span> : null}
                    {entry.merge_commit_sha ? (
                      <span>merged as {entry.merge_commit_sha.slice(0, 7)}</span>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export interface ProtectionSummary {
  pattern: string;
  allow_direct_push: boolean;
  block_force: boolean;
  block_delete: boolean;
  required_approvals: number;
  dismiss_stale: boolean;
  approval_rules?: Array<{ teams: string[]; min_approvals: number }>;
}

export interface WebhookSummary {
  id: number;
  config: { url: string };
  events: string[];
  active: boolean;
  last_response?: { code: number | null; status: string };
}

export interface WebhookDeliverySummary {
  guid: string;
  event: string;
  action: string | null;
  status: string;
  status_code: number;
  created_at: string;
  error?: string;
}

/** The mirror state the settings card renders; mirrors the API's `mirror` object (D44). */
export interface MirrorSummary {
  upstream: string;
  prefixes: string[];
  interval_seconds: number;
  has_credentials: boolean;
  consecutive_failures: number;
  last_run: {
    started_at: number;
    finished_at: number;
    changes: Array<{ ref: string; change: string }>;
    rejected: Array<{ ref: string; message: string }>;
    error: string | null;
  } | null;
}

/**
 * The pull-mirror card (D44).
 *
 * It says out loud that a mirrored repository is read-only for clients, because the push
 * refusal is the surprising part: without that sentence, "why can I not push here" has no
 * answer on the page that made it true.
 */
export function MirrorCard(props: { repository: string; mirror?: MirrorSummary | null }) {
  const base = `/${props.repository}`;
  const mirror = props.mirror ?? null;
  const run = mirror?.last_run ?? null;
  const defaults = ["refs/heads/", "refs/tags/"];

  return (
    <>
      <SettingsCard title="Mirror">
        <p class="muted">
          A pull mirror copies an upstream repository into this one on a timer, and runs no
          hooks: the fetch is Korrekt acting as an administrator, not a client pushing.
          While a mirror is set this repository is read-only for clients — a push is refused
          and names the upstream, rather than being accepted and then rewound by the next
          fetch.
        </p>

        {mirror ? (
          <>
            <dl class="fact-list">
              <dt>Upstream</dt>
              <dd>
                <code>{mirror.upstream}</code>
              </dd>
              <dt>Prefixes</dt>
              <dd>
                <code>{mirror.prefixes.join(" ")}</code>
              </dd>
              <dt>Every</dt>
              <dd>{Math.round(mirror.interval_seconds / 60)} minutes</dd>
              <dt>Credentials</dt>
              <dd>
                {mirror.has_credentials ? "configured, never shown again" : "none — anonymous fetch"}
              </dd>
              <dt>Last fetch</dt>
              <dd>
                {run === null ? (
                  "never — the next tick fetches"
                ) : run.error ? (
                  <>
                    Failed <RelativeTime value={new Date(run.finished_at * 1000).toISOString()} />
                    {mirror.consecutive_failures > 1
                      ? ` (${mirror.consecutive_failures} attempts in a row)`
                      : ""}
                    : {run.error}
                  </>
                ) : (
                  <>
                    <RelativeTime value={new Date(run.finished_at * 1000).toISOString()} /> ·{" "}
                    {run.changes.length} ref(s) changed · {run.rejected.length} rejected
                  </>
                )}
              </dd>
            </dl>

            {run && run.rejected.length > 0 ? (
              <ul class="list">
                {run.rejected.map((rejection) => (
                  <li class="list__row">
                    <div class="list__main">
                      <div class="list__title">
                        <code>{rejection.ref}</code>
                      </div>
                      <div class="list__meta">{rejection.message}</div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}

            <div class="form__actions">
              <form method="post" action={`${base}/settings/mirror/fetch`}>
                <button class="btn btn--primary" type="submit">
                  Fetch now
                </button>
              </form>
              <a class="btn" href={`${base}/settings/mirror/delete`}>
                Stop mirroring…
              </a>
            </div>
          </>
        ) : (
          <p class="muted">This repository is not mirrored.</p>
        )}
      </SettingsCard>

      <SettingsCard title={mirror ? "Change the mirror" : "Start mirroring"}>
        <form method="post" action={`${base}/settings/mirror`} class="form">
          <label class="field">
            <span class="field__label">Upstream URL</span>
            <input
              class="input"
              name="upstream"
              type="url"
              required
              value={mirror?.upstream ?? ""}
              placeholder="https://github.com/acme/widgets.git"
            />
          </label>
          <label class="field">
            <span class="field__label">Prefixes</span>
            <input class="input" name="prefixes" value={(mirror?.prefixes ?? defaults).join(", ")} />
            <span class="field__hint">Which refs the fetch may write.</span>
          </label>
          <label class="field">
            <span class="field__label">Interval (seconds)</span>
            <input
              class="input input--narrow num"
              name="interval_seconds"
              type="number"
              min="60"
              value={mirror?.interval_seconds ?? 900}
            />
          </label>
          <label class="field">
            <span class="field__label">Username</span>
            <input class="input" name="username" autocomplete="off" placeholder="any, for a token" />
          </label>
          <label class="field">
            <span class="field__label">Password or token</span>
            <input
              class="input"
              name="password"
              type="password"
              autocomplete="new-password"
              aria-describedby="mirror-credentials-hint"
            />
            <span class="field__hint" id="mirror-credentials-hint">
              {mirror?.has_credentials
                ? "Leave both empty to keep the stored credentials."
                : "Optional: a public upstream needs none."}{" "}
              Stored on the data volume and never returned by the API.
            </span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              {mirror ? "Save mirror" : "Start mirroring"}
            </button>
          </div>
        </form>
      </SettingsCard>
    </>
  );
}

export function RepoSettingsPage(props: {
  repo: RepoSummary & {
    full_name: string;
    default_branch: string;
    clone_url?: string;
    created_at?: string;
    archived?: boolean;
    homepage?: string | null;
    topics?: string[];
  };
  protections: ProtectionSummary[];
  webhooks: WebhookSummary[];
  teams: Array<{ id: string; name: string }>;
  approvalRules: Array<{ teams: string[]; min_approvals: number }>;
  /** Absent means "not mirrored"; the API is the source of truth for the rest of it (D44). */
  mirror?: MirrorSummary | null;
  section: "general" | "branches" | "webhooks" | "danger";
}) {
  const base = `/${props.repo.full_name}`;

  return (
    <SettingsLayout
      title="Settings"
      description="How this repository behaves: what it says about itself, who may push, and what it tells other systems."
      active={props.section}
      items={repoSettingsItems(base)}
    >
      {props.section === "general" ? (
        <>
          <SettingsCard title="Repository details">
            <form method="post" action={`${base}/settings`} class="form">
              <label class="field">
                <span class="field__label">Description</span>
                <input
                  class="input"
                  name="description"
                  value={props.repo.description ?? ""}
                />
              </label>
              <label class="field">
                <span class="field__label">Website</span>
                <input
                  class="input"
                  name="homepage"
                  type="url"
                  value={props.repo.homepage ?? ""}
                  placeholder="https://"
                />
              </label>
              <label class="field">
                <span class="field__label">Topics</span>
                <input
                  class="input"
                  name="topics"
                  value={(props.repo.topics ?? []).join(", ")}
                  placeholder="forge, self-hosted"
                  aria-describedby="repo-topics-hint"
                />
                <span class="field__hint" id="repo-topics-hint">
                  Comma separated, up to 20. Lowercase letters, numbers and dashes.
                </span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="private" value="1" checked={props.repo.private} />
                <span>Private</span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="archived" value="1" checked={props.repo.archived} />
                <span>Archived — read-only, and the reason is shown on every page</span>
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Save
                </button>
              </div>
            </form>
          </SettingsCard>

          <SettingsCard title="This record">
            <dl class="fact-list">
              <dt>Default branch</dt>
              <dd>
                <code>{props.repo.default_branch}</code>
              </dd>
              <dt>Clone</dt>
              <dd>
                <code>{props.repo.clone_url ?? `/${props.repo.full_name}.git`}</code>
              </dd>
              {props.repo.created_at ? (
                <>
                  <dt>Created</dt>
                  <dd>{props.repo.created_at.slice(0, 10)}</dd>
                </>
              ) : null}
            </dl>
            <p class="muted">
              Renaming is not supported: Enroute keys a repository by its path, and moving a
              key would break every clone URL. Create a new repository and push to it if the
              name mattered.
            </p>
          </SettingsCard>

          <MirrorCard repository={props.repo.full_name} mirror={props.mirror ?? null} />
        </>
      ) : null}

      {props.section === "branches" ? (
        <>
          <SettingsCard title="Protection rules">
            {props.protections.length === 0 ? (
              <p class="muted">No protection rules.</p>
            ) : (
              <ul class="list">
                {props.protections.map((rule) => (
                  <li class="list__row">
                    <div class="list__main">
                      <div class="list__title">
                        <code>{rule.pattern}</code>
                      </div>
                      <div class="list__meta">
                        <span>
                          {rule.required_approvals > 0
                            ? `${rule.required_approvals} approval(s)`
                            : "no approvals required"}
                        </span>
                        <span>
                          ·{" "}
                          {rule.allow_direct_push
                            ? "direct pushes allowed"
                            : "pull request only"}
                        </span>
                        {rule.block_force ? <span>· no force-push</span> : null}
                        {rule.block_delete ? <span>· no delete</span> : null}
                        {(rule.approval_rules ?? []).length > 0 ? (
                          <span>
                            ·{" "}
                            {(rule.approval_rules ?? [])
                              .map(
                                (approval) =>
                                  `${approval.min_approvals} from ${approval.teams
                                    .map((team) => `@${team}`)
                                    .join(" or ")}`,
                              )
                              .join(" and ")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div class="list__end">
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/${props.repo.full_name}/settings/protection/delete?pattern=${encodeURIComponent(rule.pattern)}`}
                      >
                        Remove rule…
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SettingsCard>

          <SettingsCard title="Add a rule">
            <form
              method="post"
              action={`/${props.repo.full_name}/settings/protection`}
              class="form"
            >
              <label class="field">
                <span class="field__label">Branch</span>
                <input
                  class="input input--narrow mono"
                  name="branch"
                  value={props.repo.default_branch}
                  required
                />
                <span class="field__hint">
                  An exact name, or a pattern such as <code>release/*</code>.
                </span>
              </label>
              <label class="field">
                <span class="field__label">Required approvals</span>
                <input
                  class="input input--narrow num"
                  name="required_approvals"
                  type="number"
                  min="0"
                  max="10"
                  value="1"
                />
              </label>
              <label class="check-row">
                <input type="checkbox" name="block_force" value="1" checked />{" "}
                <span>Refuse force-pushes</span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="block_delete" value="1" checked />{" "}
                <span>Refuse deletion</span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="allow_direct_push" value="1" />{" "}
                <span>Allow direct pushes</span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="dismiss_stale" value="1" checked />{" "}
                <span>Dismiss stale approvals</span>
              </label>
              <fieldset class="field field--group">
                <legend class="field__label">Team approvals</legend>
                <p class="field__hint">
                  Every row must be satisfied on top of the count above. A team is one of
                  this group's teams, and its members are the people the rule counts.
                </p>
                {[0, 1, 2].map((index) => {
                  const existing = props.approvalRules[index];
                  return (
                    <div class="field-row">
                      <label class="field">
                        <span class="field__label">Approvals</span>
                        <input
                          class="input input--narrow num"
                          name={`approval_count_${index + 1}`}
                          type="number"
                          min="0"
                          max="10"
                          value={existing?.min_approvals ?? 0}
                        />
                      </label>
                      <label class="field">
                        <span class="field__label">From team</span>
                        <select class="select" name={`approval_team_${index + 1}`}>
                          <option value="">—</option>
                          {props.teams.map((team) => (
                            <option value={team.id} selected={existing?.teams.includes(team.id)}>
                              {team.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  );
                })}
                {props.teams.length === 0 ? (
                  <p class="muted">
                    This group has no teams yet. Create one under Groups to require a team's
                    approval.
                  </p>
                ) : null}
              </fieldset>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Save protection
                </button>
              </div>
            </form>
          </SettingsCard>
        </>
      ) : null}

      {props.section === "webhooks" ? (
        <>
          <SettingsCard title="Webhooks">
            {props.webhooks.length === 0 ? (
              <p class="muted">No webhooks.</p>
            ) : (
              <ul class="list">
                {props.webhooks.map((hook) => (
                  <li class="list__row">
                    <div class="list__main">
                      <div class="list__title">
                        <code>{hook.config.url}</code>
                      </div>
                      <div class="list__meta">
                        <span>{hook.events.join(", ")}</span>
                        <span>· {hook.active ? "active" : "disabled"}</span>
                        {hook.last_response?.code ? (
                          <span>· last response {hook.last_response.code}</span>
                        ) : null}
                      </div>
                    </div>
                    <div class="list__end">
                      <a
                        class="btn btn--sm"
                        href={`/${props.repo.full_name}/settings/hooks/${hook.id}`}
                      >
                        Deliveries
                      </a>
                      <form
                        method="post"
                        action={`/${props.repo.full_name}/settings/hooks/${hook.id}/ping`}
                      >
                        <button class="btn btn--sm" type="submit">
                          Ping
                        </button>
                      </form>
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/${props.repo.full_name}/settings/hooks/${hook.id}/delete`}
                      >
                        Delete webhook…
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SettingsCard>

          <SettingsCard title="Add a webhook">
            <form
              method="post"
              action={`${base}/settings/hooks`}
              class="form"
            >
              <label class="field">
                <span class="field__label">Payload URL</span>
                <input
                  class="input"
                  name="url"
                  type="url"
                  required
                  placeholder="https://example.com/hook"
                />
              </label>
              <label class="field">
                <span class="field__label">Events</span>
                <input class="input" name="events" value="push" placeholder="push, issues, pull_request" />
                <span class="field__hint">Comma separated. Deliveries are signed with a secret.</span>
              </label>
              <label class="field">
                <span class="field__label">Secret</span>
                <input class="input" name="secret" type="password" autocomplete="new-password" />
                <span class="field__hint">
                  Deliveries carry <code>X-Hub-Signature-256</code> when a secret is set.
                </span>
              </label>
              <label class="check-row">
                <input type="checkbox" name="active" value="1" checked /> <span>Active</span>
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Add webhook
                </button>
              </div>
            </form>
          </SettingsCard>
        </>
      ) : null}

      {props.section === "danger" ? (
        <SettingsCard title="Delete this repository">
          <p class="muted">
            Deleting removes Korrekt's review state and asks Enroute to drop the repository
            and its objects. It cannot be undone.
          </p>
          <form method="post" action={`${base}/settings/delete`} class="form">
            <label class="field">
              <span class="field__label">
                Type <code>{props.repo.full_name}</code> to confirm
              </span>
              <input class="input mono" name="confirm" required autocomplete="off" />
            </label>
            <div class="form__actions">
              <button class="btn" type="submit">
                Delete this repository
              </button>
            </div>
          </form>
        </SettingsCard>
      ) : null}
    </SettingsLayout>
  );
}

export function HookDeliveriesPage(props: {
  repo: RepoSummary & { full_name: string };
  hook: WebhookSummary;
  deliveries: WebhookDeliverySummary[];
}) {
  return (
    <>
      <PageHeader
        title="Webhook deliveries"
        description={props.hook.config.url}
        actions={
          <a class="btn" href={`/${props.repo.full_name}/settings`}>
            Repository settings
          </a>
        }
      />
      {props.deliveries.length === 0 ? (
        <Empty>No deliveries yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.deliveries.map((delivery) => (
              <li class="list__row">
                <span
                  class={`pill ${delivery.status === "OK" ? "pill--open" : "pill--fail"}`}
                >
                  {delivery.status === "OK"
                    ? `${delivery.status_code} OK`
                    : `${delivery.status_code || "no response"} failed`}
                </span>
                <div class="list__main">
                  <div class="list__title">
                    {delivery.event}
                    {delivery.action ? ` · ${delivery.action}` : ""}
                  </div>
                  <div class="list__meta">
                    <RelativeTime value={delivery.created_at} />
                    {delivery.error ? <span>{delivery.error}</span> : null}
                  </div>
                </div>
                <div class="list__end">
                  <form
                    method="post"
                    action={`/${props.repo.full_name}/settings/hooks/${props.hook.id}/deliveries/${delivery.guid}/redeliver`}
                  >
                    <button class="btn btn--sm" type="submit">
                      Redeliver
                    </button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export interface NotificationThread {
  id: number;
  unread: boolean;
  reason: string;
  updated_at: string;
  repository: { full_name: string };
  subject: { title: string; type: string; url: string };
}

export function NotificationsPage(props: { threads: NotificationThread[] }) {
  return (
    <>
      <PageHeader
        title="Notifications"
        description="Assignments, reviews, mentions and merges that involve you."
        actions={
          <form method="post" action="/notifications/read-all">
            <button class="btn" type="submit">Mark all as read</button>
          </form>
        }
      />
      {props.threads.length === 0 ? (
        <section class="card">
          <div class="card__body">
            <Empty>No notifications.</Empty>
          </div>
        </section>
      ) : (
        <section class="card">
          <ul class="list">
            {props.threads.map((thread) => (
              <li class="list__row">
                <span
                  class={
                    thread.unread
                      ? "state state--open state__icon"
                      : "state state--shut state__icon"
                  }
                  aria-label={thread.unread ? "Unread" : "Read"}
                >
                  <Icon name={thread.unread ? "open" : "shut"} size={22} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={thread.subject.url}>{thread.subject.title}</a>
                  </div>
                  <div class="list__meta">
                    {thread.repository.full_name} · {thread.reason} ·{" "}
                    <RelativeTime value={thread.updated_at} />
                  </div>
                </div>
                {thread.unread ? (
                  <form method="post" action={`/notifications/${thread.id}/read`}>
                    <button class="btn btn--sm" type="submit">
                      Mark read
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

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
                  {repo.description ? (
                    <div class="list__meta">{repo.description}</div>
                  ) : null}
                  <div class="list__meta">
                    Updated <RelativeTime value={repo.pushed_at ?? repo.updated_at ?? ""} />
                  </div>
                </div>
                <div class="list__end">
                  {repo.private ? <span class="pill pill--draft">Private</span> : null}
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
                  {repo.description ? (
                    <div class="list__meta">{repo.description}</div>
                  ) : null}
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

export interface ReleaseSummary {
  id: number;
  tag_name: string;
  name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  body: string;
  html_url: string;
  assets: Array<{ id: number; name: string; size: number; browser_download_url: string }>;
}

export function ReleasesPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  releases: ReleaseSummary[];
}) {
  return (
    <>
      <PageHeader
        title="Releases"
        description="Tagged versions with notes and binary assets."
        actions={
          <a class="btn btn--primary" href={`/${props.repo.full_name}/releases/new`}>
            New release
          </a>
        }
      />
      {props.releases.length === 0 ? (
        <Empty>No releases yet.</Empty>
      ) : (
        props.releases.map((release) => (
          <section class="card">
            <div class="card__head">
              <div class="cluster">
                <h2 class="card__title">
                  <a
                    href={`/${props.repo.full_name}/releases/tag/${encodeURIComponent(release.tag_name)}`}
                  >
                    {release.name || release.tag_name}
                  </a>
                </h2>
                <span class="pill">{release.tag_name}</span>
                {release.prerelease ? <span class="pill pill--warn">Pre-release</span> : null}
                {release.draft ? <span class="pill pill--draft">Draft</span> : null}
              </div>
            </div>
            <div class="card__body">
              <Markdown source={release.body} />
            </div>
            {release.assets.length > 0 ? (
              <ul class="list">
                {release.assets.map((asset) => (
                  <li class="list__row">
                    <span class="list__icon">
                      <Icon name="file" size={19} />
                    </span>
                    <div class="list__main">
                      <div class="list__title">
                        <a href={asset.browser_download_url}>{asset.name}</a>
                      </div>
                      <div class="list__meta">{asset.size} bytes</div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ))
      )}
    </>
  );
}

export function NewReleasePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
}) {
  return (
    <FormPage
      title="New release"
      description={`A tag plus notes, kept for ${props.repo.full_name}. Assets can be attached once it exists.`}
    >
      <form method="post" action={`/${props.repo.full_name}/releases`} class="form">
        <div class="field-row">
          <label class="field">
            <span class="field__label">Tag</span>
            <input class="input mono" name="tag_name" required placeholder="v1.0.0" />
            <span class="field__hint">Created at the target if it does not exist.</span>
          </label>
          <label class="field">
            <span class="field__label">Target</span>
            <input class="input mono" name="target_commitish" value={props.repo.default_branch} />
          </label>
        </div>
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="name" placeholder="Version 1.0.0" />
        </label>
        <label class="field">
          <span class="field__label">Notes</span>
          <textarea class="input" name="body" rows={10} placeholder="What changed?" />
          <span class="field__hint">Markdown, shown on the release page.</span>
        </label>
        <label class="check-row">
          <input type="checkbox" name="draft" value="1" /> <span>Draft — not listed yet</span>
        </label>
        <label class="check-row">
          <input type="checkbox" name="prerelease" value="1" /> <span>Pre-release</span>
        </label>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create release
          </button>
        </div>
      </form>
    </FormPage>
  );
}

/**
 * The shape of `GET /admin/overview`. The console is the one page that reads every
 * collection at once, so its report is one document rather than five round trips.
 */
export interface AdminOverview {
  version: string;
  application: { uptime_seconds: number; started_at: string; bun: string; pid: number };
  store: {
    data_dir: string;
    corruption: string | null;
    bytes: number;
    /** Largest first, in the order the API returns them. */
    records: Array<{ name: string; count: number; bytes: number }>;
  };
  registry: {
    ready: boolean;
    repositories: number;
    error: string | null;
    missing_from_git: string[];
    missing_from_store: string[];
  };
  enroute: {
    endpoint: string;
    reachable: boolean;
    latency_ms: number | null;
    error: string | null;
  };
  counts: {
    users: number;
    groups: number;
    teams: number;
    repositories: number;
    issues: number;
    pulls: number;
    runs: { total: number; queued: number; running: number; failed: number };
    jobs: { total: number; queued: number; running: number; failed: number };
    notifications: number;
    webhooks: number;
    revocations: number;
    sessions: number;
    artifacts: { count: number; bytes: number };
    audit: number;
  };
  queue: {
    queued: number;
    running: number;
    stalled: number;
    oldest_queued_at: string | number | null;
    /** `owner/name#number`, or null when nothing is waiting for a worker. */
    oldest_queued_run: string | null;
  };
}

export interface AdminUser {
  login: string;
  name: string | null;
  /** How many addresses the account has; the addresses themselves are not published here. */
  emails: number;
  primary_email: string | null;
  verified: boolean;
  groups: string[];
  teams: string[];
  repositories: number;
  sessions: number;
  /** Null when nothing this login did carried a timestamp. */
  created_at: string | null;
  url: string;
}

export interface AdminUsers {
  total_count: number;
  users: AdminUser[];
}

export interface AdminGroup {
  key: string;
  name: string;
  description: string;
  /** `idp` or `korrekt` — the same answer the access policy uses (D36). */
  membership_source: string;
  members: number;
  admins: number;
  teams: number;
  repositories: number;
  url: string;
}

export interface AdminGroups {
  total_count: number;
  groups: AdminGroup[];
}

export interface AdminRepository {
  key: string;
  description: string;
  private: boolean;
  archived: boolean;
  default_branch: string;
  /** Epoch seconds, like every timestamp the store writes. */
  created_at: string | number;
  updated_at: string | number;
  created_by: string;
  url: string;
  /** Whether Git has the repository, and whether the store has a record of it. */
  git_present: boolean;
  store_present: boolean;
}

export interface AdminRevocation {
  jti: string;
  sub: string;
  exp: number;
  revoked_at: number;
  reason: string | null;
}

/** D7's two triggers to reconsider a database, in the units the panel shows them. */
const RECORDS_WARNING = 100_000;
const DATA_DIR_WARNING = 1024 ** 3;

/** `1 234`, grouped by a narrow no-break space so a count cannot wrap between groups. */
function grouped(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202F");
}

/** `1.4 GiB`, not `1503238553`. */
function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${grouped(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${units[unit] ?? "B"}`;
}

/** Uptime in the coarsest unit that still says something: `3d 4h`, `12m`. */
function uptimeLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3600);
  const days = Math.floor(hours / 24);
  return days > 0
    ? `${days}d ${hours % 24}h`
    : `${hours}h ${Math.floor((seconds % 3600) / 60)}m`;
}

/**
 * `RelativeTime` reads milliseconds and the store writes seconds; a string is already a
 * date. Guessing the unit wrong turns a timestamp into 1970, so it is decided once.
 */
function stampValue(value: string | number | null | undefined): string | number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  return value;
}

/** Three names and a count: a table cell is not the place to unfold a whole roster. */
function someNames(names: string[]): string {
  if (names.length === 0) return "—";
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

/** "1 repository", "2 repositories" — a sentence an operator reads is not a template. */
function plural(count: number, one: string, many: string): string {
  return `${grouped(count)} ${count === 1 ? one : many}`;
}

/**
 * The operator console: every panel on one page, in the order an operator reads them.
 *
 * Tabs would hide the panel that matters at the moment it matters — drift between the
 * store and the registry is only legible next to the counts it disagrees with. Each
 * table loads on its own, so one endpoint that cannot answer leaves the rest readable
 * instead of turning the page into an error.
 */
export function AdminPage(props: {
  overview: AdminOverview;
  users?: AdminUsers;
  groups?: AdminGroups;
  repositories?: AdminRepository[];
  revocations?: AdminRevocation[];
  /** What the last on-demand pass did, when the request carried its counts. */
  maintenance?: {
    runs: number;
    jobs: number;
    artifacts: number;
    notifications: number;
    requeued: number;
    failed: number;
  };
}) {
  const overview = props.overview;
  const counts = overview.counts;
  const queue = overview.queue;

  // `owner/name#number` is the only thing the queue reports about the waiting run, so
  // the link is built from it rather than guessed from an id.
  const [, runRepo, runNumber] =
    (queue.oldest_queued_run ? /^(.+)#(\d+)$/.exec(queue.oldest_queued_run) : null) ?? [];
  const queuedRunHref = runRepo && runNumber ? `/${runRepo}/runs/${runNumber}` : undefined;
  const queuedRunLabel = runRepo && runNumber ? `${runRepo} #${runNumber}` : queue.oldest_queued_run;

  const unavailable = (what: string) => (
    <p class="notice notice--warn">
      Unavailable — the admin API did not answer for {what}. Every other panel still shows
      what it could read.
    </p>
  );

  // Drift said in words: "3 versus 4" leaves an operator to work out which side is short
  // and what that costs them.
  const drift: string[] = [];
  if (overview.registry.repositories !== counts.repositories) {
    drift.push(
      `The store holds ${grouped(counts.repositories)} repositories and the registry lists ${grouped(overview.registry.repositories)}.`,
    );
  }
  if (overview.registry.missing_from_git.length > 0) {
    drift.push(
      `The store knows ${plural(overview.registry.missing_from_git.length, "repository", "repositories")} the registry does not list (${someNames(overview.registry.missing_from_git)}): a push to any of them is refused until the registry catches up.`,
    );
  }
  if (overview.registry.missing_from_store.length > 0) {
    drift.push(
      `The registry lists ${plural(overview.registry.missing_from_store.length, "repository", "repositories")} the store has no record of (${someNames(overview.registry.missing_from_store)}): pushes are refused, because a push may not create a repository (D11).`,
    );
  }

  return (
    <div class="settings wide">
      <PageHeader
        title="Admin"
        description="What this installation is doing, how much disk it is using, and who can reach it."
        actions={
          <div class="cluster">
            <a class="btn" href="/admin/identity">
              Identity
            </a>
            <a class="btn" href="/admin/audit">
              Audit log
            </a>
          </div>
        }
      />

      <SettingsCard title="Overview">
        <div class="stats">
          <div class="stat"><div class="stat__n">{uptimeLabel(overview.application.uptime_seconds)}</div><div class="stat__k">up · version {overview.version}</div></div>
          <div class="stat"><div class="stat__n">{overview.store.corruption ? "yes" : "none"}</div><div class="stat__k">store corruption</div></div>
          <div class="stat"><div class="stat__n">{overview.registry.ready ? "yes" : "no"}</div><div class="stat__k">registry ready</div></div>
          <div class="stat"><div class="stat__n">{overview.enroute.reachable ? "yes" : "no"}</div><div class="stat__k">
              Enroute reachable
              {overview.enroute.reachable && overview.enroute.latency_ms !== null
                ? ` · ${overview.enroute.latency_ms} ms`
                : ""}
            </div></div>
          <div class="stat"><div class="stat__n">{grouped(counts.repositories)}</div><div class="stat__k">
              repositories · {grouped(overview.registry.repositories)} in the registry
            </div></div>
          <div class="stat"><div class="stat__n">{grouped(queue.queued)}</div><div class="stat__k">
              queued · {grouped(queue.running)} running · {grouped(queue.stalled)} stalled
            </div></div>
        </div>

        <p class="muted">
          Started <RelativeTime value={stampValue(overview.application.started_at)} /> · Bun{" "}
          {overview.application.bun} · pid {overview.application.pid}
        </p>

        {drift.length > 0 ? (
          drift.map((line) => <p class="console-warning">{line}</p>)
        ) : (
          <p class="muted">
            The store and the registry agree on the repository list (
            {grouped(counts.repositories)} either way).
          </p>
        )}

        <p class="muted">
          {queue.oldest_queued_run ? (
            <>
              Oldest queued run:{" "}
              {queuedRunHref ? <a href={queuedRunHref}>{queuedRunLabel}</a> : queuedRunLabel} ·
              waiting since <RelativeTime value={stampValue(queue.oldest_queued_at)} />
            </>
          ) : (
            "No run is waiting for a runner."
          )}
        </p>

        {props.maintenance ? (
          <div class="notice notice--brand">
            Maintenance pass: {grouped(props.maintenance.runs)} runs, {grouped(props.maintenance.jobs)}{" "}
            jobs, {grouped(props.maintenance.artifacts)} artifacts and{" "}
            {grouped(props.maintenance.notifications)} notifications pruned;{" "}
            {grouped(props.maintenance.requeued)} jobs re-queued and{" "}
            {grouped(props.maintenance.failed)} failed.
          </div>
        ) : null}

        <form method="post" action="/admin/maintenance" class="inline-form">
          <button class="btn" type="submit">
            Run maintenance now
          </button>
          <span class="muted">
            The retention pass and the job reaper run hourly on their own; this runs them
            immediately and reports what they did.
          </span>
        </form>

        {overview.store.corruption ? (
          <div class="notice notice--fail">Store corruption: {overview.store.corruption}</div>
        ) : null}
        {overview.registry.error ? (
          <div class="notice notice--fail">Registry: {overview.registry.error}</div>
        ) : null}

        <h3>Recorded</h3>
        <dl class="fact-list">
          <dt>Users</dt>
          <dd>{grouped(counts.users)}</dd>
          <dt>Groups</dt>
          <dd>{grouped(counts.groups)}</dd>
          <dt>Teams</dt>
          <dd>{grouped(counts.teams)}</dd>
          <dt>Issues</dt>
          <dd>{grouped(counts.issues)}</dd>
          <dt>Pull requests</dt>
          <dd>{grouped(counts.pulls)}</dd>
          <dt>Runs</dt>
          <dd>
            {grouped(counts.runs.total)} — {grouped(counts.runs.queued)} queued,{" "}
            {grouped(counts.runs.running)} running, {grouped(counts.runs.failed)} failed
          </dd>
          <dt>Jobs</dt>
          <dd>{grouped(counts.jobs.total)}</dd>
          <dt>Sessions</dt>
          <dd>{grouped(counts.sessions)}</dd>
          <dt>Notifications</dt>
          <dd>{grouped(counts.notifications)}</dd>
          <dt>Webhooks</dt>
          <dd>{grouped(counts.webhooks)}</dd>
          <dt>Artifacts</dt>
          <dd>
            {grouped(counts.artifacts.count)} · {sizeLabel(counts.artifacts.bytes)}
          </dd>
          <dt>Audit records</dt>
          <dd>{grouped(counts.audit)}</dd>
          <dt>Revoked tokens</dt>
          <dd>{grouped(counts.revocations)}</dd>
        </dl>
      </SettingsCard>

      <SettingsCard title="Storage">
        <dl class="fact-list">
          <dt>Data directory</dt>
          <dd>
            <code>{overview.store.data_dir}</code>
          </dd>
          <dt>Total size</dt>
          <dd>{sizeLabel(overview.store.bytes)}</dd>
          <dt>Corruption</dt>
          <dd>{overview.store.corruption ?? "none"}</dd>
        </dl>

        {overview.store.records.length === 0 ? (
          <p class="muted">No collection has written a record yet.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                Record collections in the data directory, largest first
              </caption>
              <thead>
                <tr>
                  <th scope="col">Collection</th>
                  <th scope="col" class="col-number">Records</th>
                  <th scope="col" class="col-number">Size</th>
                </tr>
              </thead>
              <tbody>
                {overview.store.records.map((record) => (
                  <tr>
                    <td>
                      <code>{record.name}</code>
                    </td>
                    <td class="col-number">{grouped(record.count)}</td>
                    <td class="col-number">{sizeLabel(record.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {overview.store.records
          .filter((record) => record.count > RECORDS_WARNING)
          .map((record) => (
            <p class="console-warning">
              {record.name} holds {grouped(record.count)} records. D7 names 100 000 in one
              collection as the point to reconsider a database, and this one is past it.
            </p>
          ))}
        {overview.store.bytes > DATA_DIR_WARNING ? (
          <p class="console-warning">
            The data directory is {sizeLabel(overview.store.bytes)}. D7 names 1 GiB as the
            other point to reconsider a database: the projection holds every record in
            memory.
          </p>
        ) : null}
      </SettingsCard>

      <SettingsCard title="Enroute">
        <dl class="fact-list">
          <dt>Endpoint</dt>
          <dd>
            <code>{overview.enroute.endpoint}</code>
          </dd>
          <dt>Reachable</dt>
          <dd>{overview.enroute.reachable ? "yes" : "no"}</dd>
          <dt>Latency</dt>
          <dd>
            {overview.enroute.latency_ms === null
              ? "—"
              : `${overview.enroute.latency_ms} ms`}
          </dd>
          <dt>Last error</dt>
          <dd>{overview.enroute.error ?? "none"}</dd>
        </dl>
        <p class="muted">
          Enroute serves Git and holds the refs; this panel only asks whether it answers,
          because the registry's own cache can be older than that answer.
        </p>
      </SettingsCard>

      <SettingsCard title="Queue and runs">
        <div class="stats">
          <div class="stat"><div class="stat__n">{grouped(queue.queued)}</div><div class="stat__k">jobs queued</div></div>
          <div class="stat"><div class="stat__n">{grouped(queue.running)}</div><div class="stat__k">jobs running</div></div>
          <div class="stat"><div class="stat__n">{grouped(counts.runs.failed)}</div><div class="stat__k">runs failed</div></div>
          <div class="stat"><div class="stat__n">{grouped(queue.stalled)}</div><div class="stat__k">stalled</div></div>
        </div>
        <p class="muted">
          {grouped(counts.runs.total)} runs and {grouped(counts.jobs.total)} jobs recorded;{" "}
          {grouped(counts.runs.queued)} runs still queued and {grouped(counts.runs.running)}{" "}
          running.
        </p>
        {queue.stalled > 0 ? (
          <p class="console-warning">
            {grouped(queue.stalled)} {queue.stalled === 1 ? "job is" : "jobs are"} stalled:
            the lease expired and no worker renewed it. The next worker that asks for work
            re-queues {queue.stalled === 1 ? "it" : "them"} (three attempts, then the run
            fails), so a count that does not fall means no worker is asking — start one with{" "}
            <code>docker compose up -d runner</code>.
          </p>
        ) : (
          <p class="muted">
            Nothing is stalled: every running job holds a lease a worker is renewing.
          </p>
        )}
      </SettingsCard>

      <SettingsCard title="Users">
        {props.users === undefined ? (
          unavailable("the user list")
        ) : props.users.users.length === 0 ? (
          <p class="muted">
            Nobody recorded yet. A login appears here as soon as it owns something — a
            repository, an issue, a session.
          </p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                {plural(props.users.total_count, "user", "users")}, with the groups and teams
                that grant them access
              </caption>
              <thead>
                <tr>
                  <th scope="col">Login</th>
                  <th scope="col">Name</th>
                  <th scope="col">Email</th>
                  <th scope="col" class="drop-md">Groups</th>
                  <th scope="col" class="drop-md">Teams</th>
                  <th scope="col" class="col-number">Repositories</th>
                  <th scope="col" class="drop-sm col-number">Sessions</th>
                </tr>
              </thead>
              <tbody>
                {props.users.users.map((user) => (
                  <tr>
                    <td>
                      <a href={`/users/${encodeURIComponent(user.login)}`}>{user.login}</a>
                    </td>
                    <td>{user.name ?? "—"}</td>
                    <td>
                      {user.primary_email ?? <span class="muted">no address</span>}
                      {user.primary_email ? (
                        <div class="muted">
                          {user.verified ? "verified" : "not verified"}
                          {user.emails > 1 ? ` · ${grouped(user.emails)} addresses` : ""}
          </div>
                    ) : null}
                  </td>
                  <td class="drop-md">{someNames(user.groups)}</td>
                  <td class="drop-md">{someNames(user.teams)}</td>
                  <td class="col-number">{grouped(user.repositories)}</td>
                  <td class="drop-sm col-number">{grouped(user.sessions)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Groups">
        {props.groups === undefined ? (
          unavailable("the group list")
        ) : props.groups.groups.length === 0 ? (
          <p class="muted">No group has been created yet.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                Groups, where their membership comes from, and what each one holds
              </caption>
              <thead>
                <tr>
                  <th scope="col">Key</th>
                  <th scope="col">Name</th>
                  <th scope="col" class="drop-md">Membership</th>
                  <th scope="col" class="col-number">Members</th>
                  <th scope="col" class="col-number">Admins</th>
                  <th scope="col" class="drop-sm col-number">Teams</th>
                  <th scope="col" class="drop-sm col-number">Repositories</th>
                </tr>
              </thead>
              <tbody>
                {props.groups.groups.map((group) => (
                  <tr>
                    <td>
                      <a href={`/groups/${encodeURIComponent(group.key)}`}>{group.key}</a>
                    </td>
                    <td>{group.name}</td>
                    <td class="drop-md">
                      <span class="pill">{group.membership_source}</span>
                    </td>
                    <td class="col-number">{grouped(group.members)}</td>
                    <td class="col-number">{grouped(group.admins)}</td>
                    <td class="drop-sm col-number">{grouped(group.teams)}</td>
                    <td class="drop-sm col-number">{grouped(group.repositories)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Repositories">
        {props.repositories === undefined ? (
          unavailable("the repository list")
        ) : props.repositories.length === 0 ? (
          <p class="muted">No repository exists yet.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                Repositories, their visibility, and whether Git and the store both hold them
              </caption>
              <thead>
                <tr>
                  <th scope="col">Repository</th>
                  <th scope="col">Visibility</th>
                  <th scope="col">In Git</th>
                  <th scope="col" class="drop-md">Created by</th>
                  <th scope="col" class="drop-md">Updated</th>
                </tr>
              </thead>
              <tbody>
                {props.repositories.map((repository) => (
                  <tr>
                    <td>
                      <a href={`/${repository.key}`}>{repository.key}</a>
                      {repository.description ? (
                        <div class="muted">{repository.description}</div>
                      ) : null}
                    </td>
                    <td>
                      <span class={`pill ${repository.private ? "pill--draft" : "pill--open"}`}>
                        {repository.private ? "Private" : "Public"}
                      </span>{" "}
                      {repository.archived ? <span class="pill pill--draft">Archived</span> : null}
                    </td>
                    <td>
                      {repository.git_present ? (
                        <span class="muted">present</span>
                      ) : (
                        // A repository the registry does not list answers every push with a
                        // refusal, so the row has to say so rather than show a dash.
                        <span class="console-alert">missing from Git</span>
                      )}
                      {repository.store_present ? null : (
                        <div class="console-alert">no store record</div>
                      )}
                    </td>
                    <td class="drop-md">
                      <a href={`/users/${encodeURIComponent(repository.created_by)}`}>
                        {repository.created_by}
                      </a>
                    </td>
                    <td class="drop-md">
                      <RelativeTime value={stampValue(repository.updated_at)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Revoked tokens">
        <p class="muted">
          A revoked token is refused even if it has not expired. Un-revoking puts it back in
          use until its own expiry.
        </p>
        {props.revocations === undefined ? (
          unavailable("the revocation list")
        ) : props.revocations.length === 0 ? (
          <p class="muted">No token is revoked.</p>
        ) : (
          <ul class="list">
            {props.revocations.map((revocation) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <code>{revocation.jti}</code>
                  </div>
                  <div class="list__meta">
                    <span>{revocation.sub || "unknown subject"}</span>
                    <span>
                      revoked <RelativeTime value={stampValue(revocation.revoked_at)} />
                    </span>
                    <span>
                      expires <RelativeTime value={stampValue(revocation.exp)} />
                    </span>
                    {revocation.reason ? <span>{revocation.reason}</span> : null}
                  </div>
                </div>
                <div class="list__end">
                  <a
                    class="btn btn--sm btn--quiet"
                    href={`/admin/revocations/delete?jti=${encodeURIComponent(revocation.jti)}`}
                  >
                    Un-revoke…
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}

        <h3>Revoke a token</h3>
        <form method="post" action="/admin/revocations" class="stack">
          <label>
            jti
            <input name="jti" required placeholder="token identifier" />
          </label>
          <label>
            Subject
            <input name="sub" placeholder="user-1" />
          </label>
          <label>
            Reason
            <input name="reason" placeholder="incident" />
          </label>
          <label class="check-row">
            <input type="checkbox" name="confirm" value="1" required />
            <span>I understand this token stops working immediately.</span>
          </label>
          <button class="btn btn--danger" type="submit">Revoke token</button>
        </form>
      </SettingsCard>
    </div>
  );
}

export interface AuditEntry {
  id: string;
  at: number;
  actor: { sub: string; login: string };
  action: string;
  scope: string;
  target: string;
  ip?: string;
  userAgent?: string;
  detail?: Record<string, string | number | boolean>;
}

/**
 * One page of the audit log (D36), shared by the instance view and the group view.
 *
 * The filters live in the query string so a view can be bookmarked and sent to someone
 * else, and the export link carries the same query — an export that ignored the filters
 * would be a different document from the one on screen.
 */
export function AuditLogPage(props: {
  title: string;
  description: string;
  entries: AuditEntry[];
  total: number;
  page: number;
  perPage: number;
  actionPath: string;
  filters: { actor?: string; action?: string; since?: string; until?: string };
  actions: string[];
  note?: string;
}) {
  const query = new URLSearchParams();
  if (props.filters.actor) query.set("actor", props.filters.actor);
  if (props.filters.action) query.set("action", props.filters.action);
  if (props.filters.since) query.set("since", props.filters.since);
  if (props.filters.until) query.set("until", props.filters.until);
  const exportQuery = new URLSearchParams(query);
  exportQuery.set("format", "csv");
  exportQuery.set("per_page", "200");

  const pageHref = (page: number) => {
    const next = new URLSearchParams(query);
    if (page > 1) next.set("page", String(page));
    const search = next.toString();
    return search ? `${props.actionPath}?${search}` : props.actionPath;
  };

  const lastPage = Math.max(1, Math.ceil(props.total / Math.max(props.perPage, 1)));

  return (
    <>
      <PageHeader
        title={props.title}
        description={props.description}
        actions={
          <a class="btn" href={`${props.actionPath}?${exportQuery.toString()}`} download>
            Export CSV
          </a>
        }
      />
      {props.note ? <p class="muted">{props.note}</p> : null}

      <section class="card">
        <div class="card__body">
          <form class="form" method="get" action={props.actionPath}>
            <div class="field-row">
              <label class="field">
                <span class="field__label">Actor</span>
                <input class="input" name="actor" value={props.filters.actor ?? ""} placeholder="anyone" />
              </label>
              <label class="field">
                <span class="field__label">Action</span>
                <select class="select" name="action">
                  <option value="">any action</option>
                  {props.actions.map((action) => (
                    <option value={action} selected={props.filters.action === action}>
                      {action}
                    </option>
                  ))}
                </select>
              </label>
              <label class="field">
                <span class="field__label">Since</span>
                <input class="input" name="since" type="date" value={props.filters.since ?? ""} />
              </label>
              <label class="field">
                <span class="field__label">Until</span>
                <input class="input" name="until" type="date" value={props.filters.until ?? ""} />
              </label>
            </div>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Filter
              </button>
              <a class="btn" href={props.actionPath}>
                Clear
              </a>
            </div>
          </form>
        </div>
      </section>

      {props.entries.length === 0 ? (
        <Empty>
          <p>No records match this view.</p>
          <p class="muted">
            The log is append-only: entries appear as people act, and never change
            afterwards.
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="muted" style="text-align:left">
                  {props.total} {props.total === 1 ? "record" : "records"}, newest first
                </caption>
                <thead>
                  <tr>
                    <th scope="col" class="col-when">When</th>
                    <th scope="col" class="col-actor">Actor</th>
                    <th scope="col">Action</th>
                    <th scope="col" class="col-scope">Scope</th>
                    <th scope="col" class="col-address">From</th>
                  </tr>
                </thead>
                <tbody>
                  {props.entries.map((entry) => (
                    <tr>
                      <td class="col-when">
                        <time datetime={new Date(entry.at * 1000).toISOString()}>
                          {new Date(entry.at * 1000).toISOString().replace("T", " ").slice(0, 16)}
                        </time>
                      </td>
                      <td class="col-actor">
                        {entry.actor.login ? (
                          <a href={`/users/${entry.actor.login}`}>{entry.actor.login}</a>
                        ) : (
                          <span class="muted">system</span>
                        )}
                      </td>
                      <td>
                        <code>{entry.action}</code>
                        {entry.target ? (
                          <div class="audit-target muted">{entry.target}</div>
                        ) : null}
                        {entry.detail ? (
                          <div class="audit-detail muted">
                            {Object.entries(entry.detail)
                              .slice(0, 4)
                              .map(([key, value]) => `${key}=${String(value)}`)
                              .join(" · ")}
                          </div>
                        ) : null}
                      </td>
                      <td class="col-scope">
                        {entry.scope ? <code>{entry.scope}</code> : <span class="muted">—</span>}
                      </td>
                      <td class="col-address">
                        {entry.ip ? <code>{entry.ip}</code> : <span class="muted">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {lastPage > 1 ? (
        <nav class="pagination" aria-label="Audit log pages">
          {props.page > 1 ? (
            <a class="btn" href={pageHref(props.page - 1)} rel="prev">
              Newer
            </a>
          ) : null}
          <span class="muted">
            Page {props.page} of {lastPage}
          </span>
          {props.page < lastPage ? (
            <a class="btn" href={pageHref(props.page + 1)} rel="next">
              Older
            </a>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

const NOTIFICATION_REASONS: Array<{ key: string; label: string; detail: string }> = [
  { key: "assign", label: "Assigned to me", detail: "Someone puts an issue or pull request on you." },
  { key: "review_requested", label: "Review requested", detail: "You are asked to review a pull request." },
  { key: "mention", label: "Mentions", detail: "Your handle appears in a comment." },
  { key: "comment", label: "Comments", detail: "Someone comments after you." },
  { key: "state_change", label: "Closed or reopened", detail: "Something you follow changes state." },
  { key: "merge", label: "Merged", detail: "A pull request you opened is merged." },
];

export function NotificationSettingsPage(props: {
  available: boolean;
  email: boolean;
  events: Record<string, boolean>;
  address: string | null;
  saved: boolean;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="What Korrekt should tell you about, and where."
      active="notifications"
      items={SETTINGS_NAV}
    >
      {props.saved ? <StatusMessage>Notification settings saved.</StatusMessage> : null}

      <SettingsCard title="In-app">
        <p class="muted">
          Notifications always appear in <a href="/notifications">your list</a>. There is
          nothing to configure.
        </p>
      </SettingsCard>

      <SettingsCard title="Email">
        {props.available ? (
          <form method="post" action="/settings/notifications" class="form">
            <p class="muted">
              {props.address
                ? `Messages go to ${props.address}.`
                : "This installation has no address for you yet; ask an administrator to set one."}
            </p>
            <label class="check-row">
              <input type="checkbox" name="email" value="1" checked={props.email} />
              <span>Email me about the events below</span>
            </label>
            <fieldset class="field field--group">
              <legend class="field__label">Email me when</legend>
              {NOTIFICATION_REASONS.map((reason) => (
                <label class="check-row">
                  <input
                    type="checkbox"
                    name={`event_${reason.key}`}
                    value="1"
                    checked={props.events[reason.key] !== false}
                  />
                  <span>
                    <b>{reason.label}</b> — {reason.detail}
                  </span>
                </label>
              ))}
            </fieldset>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Save notification settings
              </button>
            </div>
          </form>
        ) : (
          <p class="muted">
            This installation has no mail relay configured, so email is unavailable. In-app
            notifications still work.
          </p>
        )}
      </SettingsCard>
    </SettingsLayout>
  );
}

export interface GroupIssueRow {
  repo: string;
  number: number;
  title: string;
  state: string;
  labels: Array<{ name: string; color: string }>;
  user?: { login: string } | null;
  assignees: Array<{ login: string }>;
  milestone?: { title: string } | null;
  comments: number;
  updated_at: string;
}

/**
 * One board across a whole group (D36's group, GitHub's "organisation issues").
 *
 * The rows come from each repository's own issue list rather than a second index: there is
 * still exactly one projection (D7), and the repository column is the only thing this view
 * adds. Filters are in the query string, so a filtered board is a link someone can paste.
 */
export function GroupIssuesPage(props: {
  group: { login: string; name: string };
  repos: string[];
  issues: GroupIssueRow[];
  state: string;
  filters: { repo?: string; assignee?: string; label?: string };
  canWrite: boolean;
  viewer: string | null;
}) {
  const base = `/groups/${props.group.login}`;
  const query = new URLSearchParams();
  if (props.state !== "open") query.set("state", props.state);
  if (props.filters.repo) query.set("repo", props.filters.repo);
  if (props.filters.assignee) query.set("assignee", props.filters.assignee);
  if (props.filters.label) query.set("label", props.filters.label);
  const qs = query.toString();
  const stateHref = (state: string) => {
    const next = new URLSearchParams(query);
    if (state === "open") next.delete("state");
    else next.set("state", state);
    const search = next.toString();
    return `${base}/issues${search ? `?${search}` : ""}`;
  };

  return (
    <>
      <PageHeader
        title={`${props.group.name || props.group.login} issues`}
        description={`Everything ${props.state === "open" ? "open" : props.state} across ${props.repos.length} ${props.repos.length === 1 ? "repository" : "repositories"}.`}
        actions={
          <a class="btn" href={base}>
            Group overview
          </a>
        }
      />

      <section class="card">
        <div class="card__body">
          <form class="form" method="get" action={`${base}/issues`}>
            <input type="hidden" name="state" value={props.state} />
            <div class="field-row">
              <label class="field">
                <span class="field__label">Repository</span>
                <select class="select" name="repo">
                  <option value="">any repository</option>
                  {props.repos.map((repo) => (
                    <option value={repo} selected={props.filters.repo === repo}>
                      {repo}
                    </option>
                  ))}
                </select>
              </label>
              <label class="field">
                <span class="field__label">Assignee</span>
                <input class="input" name="assignee" value={props.filters.assignee ?? ""} placeholder="anyone" />
              </label>
              <label class="field">
                <span class="field__label">Label</span>
                <input class="input" name="label" value={props.filters.label ?? ""} placeholder="any label" />
              </label>
            </div>
            <div class="form__actions">
              <button class="btn" type="submit">
                Apply
              </button>
              <a class="btn" href={`${base}/issues`}>
                Clear
              </a>
            </div>
          </form>
        </div>
      </section>

      <div class="cluster filters-bar">
        <div class="seg" role="group" aria-label="Filter by state">
          <a
            href={stateHref("open")}
            aria-current={props.state === "open" ? "true" : undefined}
          >
            Open
          </a>
          <a
            href={stateHref("closed")}
            aria-current={props.state === "closed" ? "true" : undefined}
          >
            Closed
          </a>
        </div>
      </div>

      {props.issues.length === 0 ? (
        <Empty>
          <p>No issues match this view.</p>
          <p class="muted">
            {props.state === "open"
              ? "Nothing open in this group's repositories."
              : "Try the open tab."}
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="visually-hidden">
                  {props.state} issues across {props.group.name || props.group.login}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <span class="visually-hidden">State</span>
                    </th>
                    <th scope="col">Issue</th>
                    <th scope="col" class="col-repo">Repository</th>
                    <th scope="col" class="col-assignee">Assignee</th>
                    <th scope="col" class="col-comments">Comments</th>
                    <th scope="col" class="col-updated">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {props.issues.map((issue) => (
                    <tr>
                      <td class="col-state">
                        <span
                          class={`state ${issue.state === "open" ? "state--open" : "state--shut"}`}
                        >
                          <span aria-hidden="true">
                            <Icon name={issue.state === "open" ? "open" : "shut"} size={18} />
                          </span>
                          <span class="visually-hidden">{issue.state}</span>
                        </span>
                      </td>
                      <td class="col-issue">
                        <a class="list__title" href={`/${issue.repo}/issues/${issue.number}`}>
                          {issue.title}
                        </a>
                        <span class="num muted">#{issue.number}</span>
                        <div class="issue-labels">
                          {issue.labels.map((label) => (
                            <span class="lbl" style={labelStyle(label.color)}>
                              {label.name}
                            </span>
                          ))}
                        </div>
                        <div class="board-mobile-meta muted">
                          {issue.repo} · {issue.user?.login ?? "unknown"} ·{" "}
                          {issue.comments} comments
                        </div>
                      </td>
                      <td class="col-repo">
                        <a href={`/${issue.repo}`}>
                          {issue.repo.replace(`${props.group.login}/`, "")}
                        </a>
                      </td>
                      <td class="col-assignee">
                        {issue.assignees.length === 0 ? (
                          <span class="muted">—</span>
                        ) : (
                          issue.assignees.map((assignee) => assignee.login).join(", ")
                        )}
                      </td>
                      <td class="col-comments">{issue.comments}</td>
                      <td class="col-updated">
                        <RelativeTime value={issue.updated_at} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </>
  );
}

export function EmailSettingsPage(props: {
  emails: Array<{ email: string; primary: boolean; verified: boolean; visibility: string }>;
  mailAvailable: boolean;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="The addresses on your account, and which one Korrekt writes to."
      active="emails"
      items={SETTINGS_NAV}
    >
      <SettingsCard title="Addresses">
        {props.emails.length === 0 ? (
          <p class="muted">
            No address yet. Sign in through an identity provider that sends one.
          </p>
        ) : (
          <ul class="list">
            {props.emails.map((entry) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">{entry.email}</div>
                  <div class="list__meta">
                    <span class={entry.primary ? "pill pill--brand" : "pill"}>
                      {entry.primary ? "primary" : "secondary"}
                    </span>
                    <span>{entry.verified ? "verified" : "not verified"}</span>
                    <span>· {entry.visibility}</span>
                  </div>
                </div>
                <div class="email-actions">
                  {!entry.primary && entry.verified ? (
                    <form method="post" action="/settings/emails/primary">
                      <input type="hidden" name="email" value={entry.email} />
                      <button class="btn btn--sm" type="submit">
                        Make primary
                      </button>
                    </form>
                  ) : null}
                  {!entry.primary ? (
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`/settings/emails/delete?email=${encodeURIComponent(entry.email)}`}
                    >
                      Remove {entry.email}…
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Add an address">
        <form method="post" action="/settings/emails" class="form">
          <label class="field">
            <span class="field__label">Email address</span>
            <input
              class="input"
              name="email"
              type="email"
              required
              placeholder="you@example.com"
            />
            <span class="field__hint">
              {props.mailAvailable
                ? "A verification link is emailed to the new address. Until it is used, the address cannot become primary and is never mailed notifications."
                : "This installation has no mail relay, so no verification link can be sent. The address is stored unverified."}
            </span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}

/**
 * A user agent string is evidence, not a heading: it is long, it repeats itself, and no
 * one reads it at a glance. Name the browser and keep the raw string as the detail.
 */
function browserName(userAgent: string | undefined): string {
  if (!userAgent) return "Unknown browser";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Firefox\//.test(userAgent)
        ? "Firefox"
        : /Chrome\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : /curl\//.test(userAgent)
              ? "curl"
              : null;
  const system = /Windows/.test(userAgent)
    ? "Windows"
    : /Android/.test(userAgent)
      ? "Android"
      : /iPhone|iPad/.test(userAgent)
        ? "iOS"
        : /Mac OS X|Macintosh/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : null;
  if (!browser) return userAgent;
  return system ? `${browser} on ${system}` : browser;
}

export function SessionsPage(props: {
  sessions: Array<{
    id: string;
    createdAt: number;
    lastSeenAt: number;
    userAgent?: string;
    ip?: string;
    current: boolean;
  }>;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="Where you are signed in. Signing out everywhere revokes every session at once."
      active="sessions"
      items={SETTINGS_NAV}
    >
      <SettingsCard title="Signed-in browsers">
        {props.sessions.length === 0 ? (
          <p class="muted">
            Nothing recorded yet. Signing in again creates a session record.
          </p>
        ) : (
          <ul class="list">
            {props.sessions.map((session) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    {browserName(session.userAgent)}
                    {session.current ? <span class="pill pill--brand">This browser</span> : null}
                  </div>
                  <div class="list__meta">
                    <span>
                      started <RelativeTime value={session.createdAt * 1000} />
                    </span>
                    {session.ip ? <span>· {session.ip}</span> : null}
                  </div>
                  {session.userAgent ? (
                    <div class="session-agent muted">{session.userAgent}</div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Sign out everywhere">
        <p class="muted">
          Every session for this account is revoked immediately, including this one. Access
          tokens are separate: revoke those under Access tokens.
        </p>
        <div class="form__actions row-gap">
          <a class="btn" href="/settings/sessions/revoke">
            Sign out everywhere…
          </a>
        </div>
      </SettingsCard>
    </SettingsLayout>
  );
}

export interface RunSummary {
  number: number;
  sha: string;
  ref: string;
  event: string;
  status: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  created_by: string;
  job_count: number;
  jobs?: Array<{
    id: string;
    name: string;
    status: string;
    conclusion: string | null;
    attempts: number;
    runner: string | null;
    error: string | null;
    started_at: string | null;
    completed_at: string | null;
    image?: string;
    steps?: Array<{ run: string; name?: string }>;
  }>;
}

/** Runs for one repository (D39). The trigger is manual in this version; push is next. */
export function RunsPage(props: {
  repo: RepoSummary & { full_name: string };
  runs: RunSummary[];
  viewer: string | null;
  canWrite: boolean;
  flash?: string;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title="Runs"
        description="Pipelines from .korrekt/ci.yml at the commit being tested."
        actions={
          props.canWrite ? (
            <form method="post" action={`${base}/runs`}>
              <button class="btn btn--primary" type="submit">
                Run pipeline
              </button>
            </form>
          ) : null
        }
      />
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}

      {props.runs.length === 0 ? (
        <Empty>
          <p>No runs yet.</p>
          <p class="muted">
            Add <code>.korrekt/ci.yml</code> to the repository, then run the pipeline.
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="visually-hidden">Runs, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <span class="visually-hidden">Status</span>
                    </th>
                    <th scope="col">Run</th>
                    <th scope="col" class="col-repo">
                      Commit
                    </th>
                    <th scope="col" class="col-assignee">
                      Event
                    </th>
                    <th scope="col" class="col-updated">
                      Started
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {props.runs.map((run) => (
                    <tr>
                      <td class="col-state">
                        <span
                          class={`state ${
                            run.status === "success"
                              ? "state--open"
                              : run.status === "failure"
                                ? "state--fail"
                                : "state--shut"
                          }`}
                          aria-hidden="true"
                        >
                          <Icon
                            name={
                              run.status === "success"
                                ? "check"
                                : run.status === "failure"
                                  ? "x"
                                  : "clock"
                            }
                            size={18}
                          />
                        </span>
                        <span class="visually-hidden">{run.status}</span>
                      </td>
                      <td>
                        <a class="list__title" href={`${base}/runs/${run.number}`}>
                          #{run.number}
                        </a>
                        <div class="muted">
                          {run.job_count} {run.job_count === 1 ? "job" : "jobs"} ·{" "}
                          <Duration from={run.started_at} to={run.completed_at} />
                        </div>
                      </td>
                      <td class="col-repo">
                        <code>{run.sha.slice(0, 7)}</code>{" "}
                        {run.ref.replace("refs/heads/", "")}
                      </td>
                      <td class="col-assignee">{run.event}</td>
                      <td class="col-updated">
                        <RelativeTime value={run.started_at ?? run.created_at} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </>
  );
}

/** One run: its jobs, their steps and the tail of the log. */
export function RunPage(props: {
  repo: RepoSummary & { full_name: string };
  run: RunSummary;
  log: string;
  accent: string;
  artifacts?: Array<{ name: string; size: number; href: string; expired: boolean }>;
  viewer: string | null;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title={`Run #${props.run.number} · ${props.run.status}`}
        description={`${props.run.sha.slice(0, 7)} on ${props.run.ref.replace("refs/heads/", "")} · ${props.run.event}`}
        actions={
          <>
            {/*
              A run that cannot finish pins the check a merge waits on, so stopping it is
              the way out (D41). Two things are deliberate here: it is a plain form, like
              every other action in this UI — no fetch, nothing to break when JS is off —
              and it posts to the endpoint `gh run cancel` uses, because the page is a
              client of the API (D19) and the API already answers a form post with a
              redirect back here.
            */}
            {props.viewer && (props.run.status === "queued" || props.run.status === "running") ? (
              <form
                method="post"
                action={`/api/v3/repos/${props.repo.full_name}/actions/runs/${props.run.number}/cancel`}
              >
                <button class="btn" type="submit">
                  Cancel run
                </button>
              </form>
            ) : null}
            <a class="btn" href={`${base}/runs`}>
              All runs
            </a>
          </>
        }
      />

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Jobs</h2>
          <div class="cluster">
            <span class="muted small">
              {(props.run.jobs ?? []).length}{" "}
              {(props.run.jobs ?? []).length === 1 ? "job" : "jobs"}
            </span>
          </div>
        </div>
        {props.run.jobs && props.run.jobs.length > 0 ? (
          <ul class="list">
            {props.run.jobs.map((job) => {
              const outcome = job.conclusion ?? job.status;
              return (
                <li class="list__row">
                  <span
                    class={`state ${
                      outcome === "success"
                        ? "state--open"
                        : outcome === "failure"
                          ? "state--fail"
                          : "state--shut"
                    } state__icon`}
                    aria-hidden="true"
                  >
                    <Icon
                      name={outcome === "success" ? "check" : outcome === "failure" ? "x" : "clock"}
                      size={20}
                    />
                  </span>
                  <div class="list__main">
                    <div class="list__title">
                      {job.name}
                      <span class="visually-hidden">{outcome}</span>
                    </div>
                    <div class="list__meta">
                      <span>{outcome}</span>
                      <Duration from={job.started_at} to={job.completed_at} />
                      {job.image ? <code>{job.image}</code> : null}
                      {job.runner ? <span>runner {job.runner}</span> : null}
                      {job.attempts > 1 ? <span>attempt {job.attempts}</span> : null}
                    </div>
                    {job.error ? <p class="notice">{job.error}</p> : null}
                    {job.steps && job.steps.length > 0 ? (
                      <ol class="run-steps">
                        {job.steps.map((step) => (
                          <li>
                            {step.name ? <span class="step-name">{step.name}</span> : null}
                            <code>{step.run}</code>
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div class="card__body">
            <p class="muted">No jobs recorded.</p>
          </div>
        )}
      </section>

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Artifacts</h2>
        </div>
        {props.artifacts && props.artifacts.length > 0 ? (
          <ul class="list">
            {props.artifacts.map((artifact) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="file" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={artifact.href}>{artifact.name}</a>
                  </div>
                  <div class="list__meta">
                    {(artifact.size / 1024).toFixed(1)} KiB
                    {artifact.expired ? " · expired" : ""}
                  </div>
                </div>
                <div class="list__end">
                  {artifact.expired ? null : props.viewer ? (
                    <a class="btn btn--sm" href={artifact.href}>
                      Download
                    </a>
                  ) : (
                    // Artifact downloads need a credential, as they do on GitHub.
                    <a class="btn btn--sm" href="/login">
                      Sign in to download
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div class="card__body">
            <p class="muted">
              Nothing was uploaded. A job uploads what its <code>artifacts:</code> key names.
            </p>
          </div>
        )}
      </section>

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Log</h2>
        </div>
        {props.log ? (
          <div class="card__body card__body--tight">
            <pre class="run-log" tabIndex={0} aria-label={`Log for run ${props.run.number}`}>
              {props.log}
            </pre>
          </div>
        ) : (
          <div class="card__body">
            <p class="muted">
              Nothing yet. A leased job writes its log here in chunks; the worker that holds
              it is {props.accent}.
            </p>
          </div>
        )}
      </section>
    </>
  );
}

export interface DashboardItem {
  repo: string;
  number: number;
  title: string;
  state: string;
  kind: "issue" | "pull";
  labels: Array<{ name: string; color: string }>;
  updatedAt: number;
}

/**
 * Your issues, or your pull requests, across every repository you can read.
 *
 * GitHub splits this into several pages; one page with tabs answers the same question and
 * keeps the counts visible, which is the part people actually use.
 */
export function DashboardPage(props: {
  kind: "issues" | "pulls";
  tabs: Array<{ id: string; label: string; count: number }>;
  active: string;
  state: string;
  items: DashboardItem[];
  viewer: string | null;
  /** The filter form belongs in the title row, not above it. */
  filter?: Child;
}) {
  const noun = props.kind === "issues" ? "issue" : "pull request";
  const href = (view: string, state: string) => {
    const query = new URLSearchParams({ view });
    if (state !== "open") query.set("state", state);
    return `/${props.kind}?${query.toString()}`;
  };

  return (
    <>
      <PageHeader
        title={props.kind === "issues" ? "Your issues" : "Your pull requests"}
        description={`${noun[0]!.toUpperCase()}${noun.slice(1)}s across every repository you can read.`}
        actions={props.filter}
      />

      <nav class="subtabs" aria-label="Views">
        {props.tabs.map((tab) => (
          <a
            class="subtab"
            href={href(tab.id, props.state)}
            aria-current={tab.id === props.active ? "page" : undefined}
          >
            {tab.label}
            <span class="pill pill--plain num">{tab.count}</span>
          </a>
        ))}
      </nav>

      <div class="cluster filters-bar">
        <div class="seg" role="group" aria-label="Filter by state">
          <a
            href={href(props.active, "open")}
            aria-current={props.state === "open" ? "true" : undefined}
          >
            Open
          </a>
          <a
            href={href(props.active, "closed")}
            aria-current={props.state === "closed" ? "true" : undefined}
          >
            Closed
          </a>
        </div>
      </div>

      {props.items.length === 0 ? (
        <Empty>
          <p>Nothing here.</p>
          <p class="muted">
            {props.active === "assigned"
              ? `You have no ${props.state} ${noun}s assigned.`
              : props.active === "created"
                ? `You have not opened a ${props.state} ${noun} yet.`
                : props.active === "review"
                  ? "No review is waiting on you."
                  : `Nobody has mentioned you in a ${props.state} ${noun}.`}
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="visually-hidden">
                  {props.state} {noun}s, {props.active}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <span class="visually-hidden">State</span>
                    </th>
                    <th scope="col">{props.kind === "issues" ? "Issue" : "Pull request"}</th>
                    <th scope="col" class="col-repo">Repository</th>
                    <th scope="col" class="col-updated">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {props.items.map((item) => (
                    <tr>
                      <td class="col-state">
                        <span
                          class={`state ${
                            item.state === "open"
                              ? "state--open"
                              : item.state === "merged"
                                ? "state--merged"
                                : "state--shut"
                          }`}
                        >
                          <span aria-hidden="true">
                            <Icon
                              name={
                                item.state === "open"
                                  ? "open"
                                  : item.state === "merged"
                                    ? "merged"
                                    : "shut"
                              }
                              size={18}
                            />
                          </span>
                          <span class="visually-hidden">{item.state}</span>
                        </span>
                      </td>
                      <td class="col-issue">
                        <a
                          class="list__title"
                          href={`/${item.repo}/${item.kind === "issue" ? "issues" : "pull"}/${item.number}`}
                        >
                          {item.title}
                        </a>
                        <span class="num muted">#{item.number}</span>
                        <div class="issue-labels">
                          {item.labels.map((label) => (
                            <span class="lbl" style={labelStyle(label.color)}>
                              {label.name}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td class="col-repo">{item.repo}</td>
                      <td class="col-updated">
                        {/* Store timestamps are seconds; the component formats milliseconds. */}
                        <RelativeTime value={item.updatedAt * 1000} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </>
  );
}

/**
 * The one settings rail, so a section added to one page is offered on every page. The
 * order follows the question a person arrives with: what this repository is, who may
 * write, what a merge needs, who may propose, what it tells other systems.
 */
export function repoSettingsItems(base: string): SettingsNavItem[] {
  return [
    { key: "general", label: "General", href: `${base}/settings/general` },
    { key: "branches", label: "Branches", href: `${base}/settings/branches` },
    { key: "approvals", label: "Approval rules", href: `${base}/settings/approvals` },
    { key: "proposals", label: "Proposals", href: `${base}/settings/proposals` },
    { key: "webhooks", label: "Webhooks", href: `${base}/settings/webhooks` },
    { key: "danger", label: "Danger zone", href: `${base}/settings/danger` },
  ];
}

export interface ApprovalRuleRecord {
  id: string;
  pattern: string;
  mode: string;
  count: number;
  optional: boolean;
  label?: string;
  approvers: Array<{ kind: "user" | "team"; subject: string }>;
}

/** What a refused form comes back with, so the person does not retype the rule. */
export interface ApprovalRuleDraftInput {
  intent: "add" | "save";
  id?: string;
  pattern: string;
  mode: string;
  count: string;
  optional: boolean;
  label: string;
  approvers: string;
}

function approverText(approvers: ApprovalRuleRecord["approvers"]): string {
  return approvers
    .map((approver) => (approver.kind === "team" ? approver.subject : `@${approver.subject}`))
    .join(", ");
}

/**
 * Every other rule travels with a form as values, because the API replaces the whole set
 * in one write (0032): editing one rule means re-stating the rest, including the floor.
 */
export function carriedRules(rules: ApprovalRuleRecord[], excludeId?: string): string {
  return JSON.stringify(
    rules
      .filter((rule) => rule.id !== excludeId)
      .map((rule) => ({
        id: rule.id,
        pattern: rule.pattern,
        mode: rule.mode,
        count: rule.count,
        optional: rule.optional,
        ...(rule.label ? { label: rule.label } : {}),
        approvers: rule.approvers,
      })),
  );
}

const RULE_MODES: Array<{ value: string; label: string; hint: string }> = [
  { value: "path", label: "Path", hint: "Applies to every changed file the pattern matches." },
  {
    value: "fallback",
    label: "Fallback",
    hint: "Applies only when no path rule matches the changed files.",
  },
  {
    value: "exclusive",
    label: "Exclusive",
    hint: "Claims a directory: broader rules stop at it. End the pattern with /** or /.",
  },
];

/**
 * Approval rules as settings (0032, 0033).
 *
 * Each rule is a form of its own: the API validates the set on write and refuses with a
 * sentence, so a save either replaces everything or changes nothing. A refusal is shown
 * inside the form that caused it, in the API's words, with the typed values kept.
 */
export function ApprovalRulesPage(props: {
  repo: RepoSummary & { full_name: string };
  floor: number;
  rules: ApprovalRuleRecord[];
  teams?: Array<{ id: string; name: string }>;
  saved?: boolean;
  error?: string;
  /** `add`, `floor`, or the id of the rule form that was refused. */
  errorTarget?: string;
  draft?: ApprovalRuleDraftInput | null;
}) {
  const base = `/${props.repo.full_name}`;
  const action = `/repos/${props.repo.full_name}/approval-rules`;
  const draft = props.draft ?? null;
  const addDraft = draft?.intent === "add" ? draft : null;
  const target = props.errorTarget ?? (props.error ? "add" : undefined);
  const errorFor = (key: string) =>
    props.error && target === key ? (
      <p class="notice notice--fail" role="alert">
        {props.error}
      </p>
    ) : null;

  const fields = (value: {
    pattern: string;
    mode: string;
    count: string;
    optional: boolean;
    label: string;
    approvers: string;
  }) => (
    <>
      <div class="field-row">
        <label>
          Path pattern
          <input
            name="pattern"
            value={value.pattern}
            required
            autocomplete="off"
            placeholder="src/**"
          />
        </label>
        <label>
          Applies to
          <select name="mode">
            {RULE_MODES.map((mode) => (
              <option value={mode.value} selected={mode.value === value.mode}>
                {mode.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div class="field-row">
        <label>
          Approvals needed
          <input name="count" type="number" min="1" max="10" value={value.count} required />
        </label>
        <label>
          Label
          <input
            name="label"
            value={value.label}
            autocomplete="off"
            placeholder="Derived from the approvers when empty"
          />
        </label>
      </div>
      <label>
        Approvers
        <input
          name="approvers"
          value={value.approvers}
          autocomplete="off"
          list="approval-teams"
          placeholder="@dana, acme/frontend"
        />
        <span class="hint">
          Comma separated. A login with no slash is a person; <code>group/team</code> names
          a team. Any user or team may approve, with or without write access (0029).
        </span>
      </label>
      <label class="check">
        <input type="checkbox" name="optional" value="1" checked={value.optional} />
        Optional — the approvers are asked, but the rule never blocks a merge
      </label>
    </>
  );

  return (
    <>
      <SettingsLayout
        title="Settings"
        description="How this repository behaves: what it says about itself, who may push, and what it tells other systems."
        active="approvals"
        items={repoSettingsItems(base)}
      >
        <SettingsCard title="Approval rules">
          {props.teams && props.teams.length > 0 ? (
            // One list for every approver field: a team id is `group/slug`, which nobody
            // types correctly from memory.
            <datalist id="approval-teams">
              {props.teams.map((team) => (
                <option value={team.id}>{team.name}</option>
              ))}
            </datalist>
          ) : null}
          {props.saved ? <StatusMessage>Approval rules saved.</StatusMessage> : null}
          <p class="muted">
            One rule set governs every protected branch (0033). Rules stack from broad to
            specific, and a rule marked exclusive stops broader rules for the paths it
            claims. Every write is validated and audited; a rule that could never be
            satisfied cannot be saved.
          </p>

          <h3>Floor</h3>
          <form method="post" action={action} class="stack stack--tight rule-editor">
            <input type="hidden" name="carried" value={carriedRules(props.rules)} />
            {errorFor("floor")}
            <label>
              Approvals required on every pull request
              <input name="floor" type="number" min="0" max="10" value={props.floor} />
              <span class="hint">
                Counts distinct people across the pull request. An approval that satisfies a
                path rule counts here too, so the floor is not an extra pool (0036).
              </span>
            </label>
            <div class="cluster">
              <button class="btn btn--primary" type="submit" name="intent" value="floor">
                Save floor
              </button>
            </div>
          </form>

          <h3>Rules</h3>
          {props.rules.length === 0 ? (
            <p class="muted">
              No path rules yet. Every pull request is governed by the floor above.
            </p>
          ) : (
            <ul class="list">
              {props.rules.map((rule) => {
                const edit = draft?.intent === "save" && draft.id === rule.id ? draft : null;
                const mode = RULE_MODES.find((candidate) => candidate.value === rule.mode);
                return (
                  <li class="list__row">
                    <div class="list__main">
                      <form method="post" action={action} class="stack stack--tight rule-editor">
                        <input
                          type="hidden"
                          name="carried"
                          value={carriedRules(props.rules, rule.id)}
                        />
                        <input type="hidden" name="floor" value={props.floor} />
                        <input type="hidden" name="id" value={rule.id} />
                        <div class="muted">
                          <code>{rule.pattern}</code> · {mode?.label ?? rule.mode}
                        </div>
                        {errorFor(rule.id)}
                        {fields(
                          edit ?? {
                            pattern: rule.pattern,
                            mode: rule.mode,
                            count: String(rule.count),
                            optional: rule.optional,
                            label: rule.label ?? "",
                            approvers: approverText(rule.approvers),
                          },
                        )}
                        <div class="cluster">
                          <button class="btn btn--primary" type="submit" name="intent" value="save">
                            Save rule
                          </button>
                          <a
                            class="btn btn--quiet"
                            href={`/${props.repo.full_name}/approval-rules/delete?id=${encodeURIComponent(rule.id)}`}
                          >
                            Delete rule…
                          </a>
                        </div>
                      </form>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <h3>Add a rule</h3>
          <form method="post" action={action} class="stack stack--tight rule-editor">
            <input type="hidden" name="carried" value={carriedRules(props.rules)} />
            <input type="hidden" name="floor" value={props.floor} />
            {errorFor("add")}
            {fields(
              addDraft ?? {
                pattern: "",
                mode: "path",
                count: "1",
                optional: false,
                label: "",
                approvers: "",
              },
            )}
            <div class="cluster">
              <button class="btn btn--primary" type="submit" name="intent" value="add">
                Add rule
              </button>
            </div>
          </form>
        </SettingsCard>
      </SettingsLayout>
    </>
  );
}

/**
 * The outside-contributions switch (0051, 0052). Turning it off stops new proposal
 * branches and leaves the existing ones alone, which is why the copy says so.
 */
export function ProposalSettingsPage(props: {
  repo: RepoSummary & { full_name: string };
  acceptOutsideContributions: boolean;
  saved?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <SettingsLayout
        title="Settings"
        description="How this repository behaves: what it says about itself, who may push, and what it tells other systems."
        active="proposals"
        items={repoSettingsItems(base)}
      >
        <SettingsCard title="Outside contributions">
          {props.saved ? <StatusMessage>Proposal settings saved.</StatusMessage> : null}
          <p class="muted">
            A proposal is a branch under <code>pr/&lt;account&gt;/…</code> belonging to one
            pull request (0050). This switch decides whether people who can read this
            repository but hold no write access may create one.
          </p>
          <form
            method="post"
            action={`/repos/${props.repo.full_name}/proposals/settings`}
            class="stack"
          >
            <label class="check">
              <input
                type="checkbox"
                name="accept_outside_contributions"
                value="1"
                checked={props.acceptOutsideContributions}
              />
              Accept proposals from readers without write access
            </label>
            <p class="hint">
              On by default (0052). Turning it off does not delete existing proposal
              branches; it stops new ones. A private repository's readers are the people it
              was granted to, so "on" is not an invitation to strangers there.
            </p>
            <div class="cluster">
              <button class="btn btn--primary" type="submit">
                Save proposal settings
              </button>
            </div>
          </form>
        </SettingsCard>
      </SettingsLayout>
    </>
  );
}
