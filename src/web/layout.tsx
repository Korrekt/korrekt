import type { Child } from "hono/jsx";

import { Icon } from "./icons";
import { Avatar, SiteFooter, StatusMessage } from "./pages";

declare module "hono" {
  interface ContextRenderer {
    (
      node: Child,
      props?: {
        title?: string;
        viewer?: { login: string } | null;
        flash?: string;
        bare?: boolean;
        /** The console view owns the viewport: no page column, no footer. */
        console?: boolean;
        /** Content hash of app.css, so a change is a new URL and never a stale cache. */
        cssVersion?: string;
      },
    ): Response | Promise<Response>;
  }
}

/**
 * The one piece of script in the product. Without it the toggle is a form that reloads
 * the page in the other theme; with it the switch is instant and the button keeps
 * pointing the right way when the operating system is deciding.
 */
const THEME_SCRIPT = `
(function () {
  var root = document.documentElement;
  var form = document.querySelector(".theme-toggle");
  if (!form) return;
  var button = form.querySelector("button");
  var field = form.querySelector('input[name="theme"]');
  var label = form.querySelector(".theme-label");
  var current = function () {
    if (root.dataset.theme) return root.dataset.theme;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };
  var describe = function (theme) {
    if (label) label.textContent = "Switch to " + (theme === "dark" ? "light" : "dark") + " theme";
    if (field) field.value = theme === "dark" ? "light" : "dark";
  };
  describe(current());
  button.addEventListener("click", function (event) {
    // The cookie is the same one /settings/theme writes, so a reload keeps the choice.
    event.preventDefault();
    var next = current() === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    document.cookie = "korrekt_theme=" + next + "; path=/; max-age=31536000; samesite=lax";
    describe(next);
  });
})();
`;


/**
 * The command palette. One overlay, one keystroke, every page. It is deliberately a
 * static list of places and actions rendered by the server: the filtering is local, so it
 * opens instantly and works on a page whose data never left the server. A menu that has to
 * fetch before it can show anything is a menu nobody uses.
 */
const PALETTE_SCRIPT = `
(function () {
  var dialog = document.getElementById("command-palette");
  if (!dialog || typeof dialog.showModal !== "function") return;
  var field = dialog.querySelector("input");
  var items = Array.prototype.slice.call(dialog.querySelectorAll("[data-palette-item]"));
  var selected = 0;

  function visible() {
    return items.filter(function (item) { return !item.hidden; });
  }
  function draw() {
    var shown = visible();
    items.forEach(function (item) { item.removeAttribute("aria-selected"); });
    if (shown[selected]) {
      shown[selected].setAttribute("aria-selected", "true");
      shown[selected].scrollIntoView({ block: "nearest" });
    }
  }
  function filter() {
    var term = field.value.trim().toLowerCase();
    items.forEach(function (item) {
      var text = (item.getAttribute("data-label") || item.textContent || "").toLowerCase();
      item.hidden = term !== "" && text.indexOf(term) === -1;
    });
    selected = 0;
    draw();
  }
  function open() {
    if (dialog.open) return;
    field.value = "";
    filter();
    dialog.showModal();
    field.focus();
  }
  function close() { if (dialog.open) dialog.close(); }

  document.querySelectorAll(".palette-open").forEach(function (button) {
    button.addEventListener("click", function (event) { event.preventDefault(); open(); });
  });
  field.addEventListener("input", filter);
  field.addEventListener("keydown", function (event) {
    var shown = visible();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      selected = Math.min(selected + 1, shown.length - 1);
      draw();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selected = Math.max(selected - 1, 0);
      draw();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown[selected]) window.location.href = shown[selected].getAttribute("href");
    }
  });
  document.addEventListener("keydown", function (event) {
    var target = event.target;
    var typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      open();
    } else if (event.key === "/" && !typing && !dialog.open) {
      event.preventDefault();
      open();
    }
  });
  dialog.addEventListener("click", function (event) {
    if (event.target === dialog) close();
  });
  dialog.addEventListener("close", function () { field.value = ""; });
  dialog.querySelectorAll("[data-palette-close]").forEach(function (button) {
    button.addEventListener("click", close);
  });
})();
`;

/**
 * The top level is a tree, not a list of links: these are the places the product has, in
 * the order they matter. A section is marked current here rather than by each page, so a
 * page cannot forget and a link cannot appear twice.
 */
const SECTIONS: { href: string; label: string; current: RegExp }[] = [
  { href: "/issues", label: "Issues", current: /^\/issues(\/|$)/ },
  { href: "/pulls", label: "Pull requests", current: /^\/pulls(\/|$)/ },
  { href: "/", label: "Repositories", current: /^\/$/ },
  { href: "/groups", label: "Groups", current: /^\/groups(\/|$)/ },
  { href: "/notifications", label: "Notifications", current: /^\/notifications(\/|$)/ },
];

export function Layout(props: {
  title?: string;
  viewer?: { login: string } | null;
  /** Instance administrator, so the header can offer the section only to those who have it. */
  admin?: boolean;
  /** The path being rendered, used to mark the current section. */
  current?: string;
  flash?: string;
  bare?: boolean;
  /** Set by the route when it renders the console view (D51). */
  console?: boolean;
  /** Content hash of app.css, passed by the renderer. */
  cssVersion?: string;
  /** The code the server was started from, so a stale page can be told from a stale build. */
  build?: string;
  /** `undefined` means "follow the operating system". */
  theme?: "light" | "dark";
  /** Where the header toggle sends you back to. */
  next?: string;
  /** Content hash of the viewer's avatar; absent falls back to the generated tile. */
  viewerAvatar?: string;
  /** Where the footer's Docs and Contact go, when an operator has their own. */
  docsUrl?: string;
  contactUrl?: string;
  children?: Child;
}) {
  const title = props.title ? `${props.title} · Korrekt` : "Korrekt";
  // With System as the choice the server cannot know what the toggle should point at;
  // this is the answer without JavaScript, and the script corrects it on load.
  const nextTheme = props.theme === "dark" ? "light" : "dark";

  return (
    <html lang="en" data-theme={props.theme}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta name="theme-color" content="#000000" />
        <title>{title}</title>
        <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" />
        {/* The version is the file's hash, not a number someone has to remember to bump:
            a stale stylesheet was served for exactly as long as the number was stale. */}
        <link rel="stylesheet" href={`/assets/app.css?v=${props.cssVersion ?? "0"}`} />
        {/* Printed, not shown: a reader who thinks a page is old can compare this with the
            server's `/healthz` and see which of the two is behind. */}
        {props.build ? <meta name="korrekt-build" content={props.build} /> : null}
      </head>
      <body class={props.bare ? "auth-body" : undefined}>
        {props.bare ? (
          props.children
        ) : (
          <>
            {/* First in the tab order: a keyboard user should never tab through the
                header to reach the page. */}
            <a class="skip-link" href="#content">
              Skip to content
            </a>
            {/* Two rows, each with one job: who you are and what you can search, then
                where you can go. A single row put the sections between a search field and
                an avatar, where they read as links rather than as places. */}
            <header class="site-header">
              <div class="header-row">
                <a class="logo" href="/" aria-label="Korrekt home">
                  <span class="logo-mark">K</span>
                  <span class="logo-text">Korrekt</span>
                </a>

                <form class="search" method="get" action="/search">
                  <input
                    type="search"
                    name="q"
                    placeholder="Search repositories and issues"
                    aria-label="Search"
                  />
                </form>

                <nav class="header-nav" aria-label="Account and workspace">
                  {props.viewer ? (
                    <>
                      {/* "New" is a menu, not a link: the thing you want to create is not
                          always a repository. */}
                      <details class="create-menu">
                        <summary class="create-summary">
                          <Icon name="plus" />
                          <span class="visually-hidden">Create new</span>
                          <Icon name="chevron-down" size={12} class="chevron" />
                        </summary>
                        <div class="create-panel">
                          <a href="/new">
                            <Icon name="repo" />
                            <span>New repository</span>
                          </a>
                          <a href="/new/issue">
                            <Icon name="issue" />
                            <span>New issue</span>
                          </a>
                          <a href="/groups/new">
                            <Icon name="group" />
                            <span>New group</span>
                          </a>
                        </div>
                      </details>
                      <details class="account-menu">
                        <summary class="account-summary">
                          {/* The same face as everywhere else. A letter in a white box
                              read as a zero, and it was the only place the real avatar
                              was not used. */}
                          <Avatar
                            login={props.viewer.login}
                            size={32}
                            version={props.viewerAvatar}
                          />
                          <span class="account-login">{props.viewer.login}</span>
                          <Icon name="chevron-down" size={12} class="chevron" />
                        </summary>
                        <div class="account-panel">
                          <a href={`/users/${props.viewer.login}`}>Your profile</a>
                          <a href="/">Your repositories</a>
                          <a href="/groups">Your groups</a>
                          <a href="/settings/profile">Settings</a>
                          <a href="/settings/tokens">Access tokens</a>
                          <form method="post" action="/logout">
                            <button class="link-button" type="submit">
                              Sign out
                            </button>
                          </form>
                        </div>
                      </details>
                    </>
                  ) : (
                    <a href="/login">Sign in</a>
                  )}
                  {/* The palette is the keyboard door to the whole product; the button is
                      for people who have not learned the shortcut yet. */}
                  <button type="button" class="palette-open" aria-label="Command palette">
                    <Icon name="search" />
                    <kbd>Ctrl K</kbd>
                  </button>
                  {/* The theme is not about being signed in: a visitor gets it too. */}
                  <form class="theme-toggle" method="post" action="/settings/theme">
                    <input type="hidden" name="next" value={props.next ?? "/"} />
                    <input type="hidden" name="theme" value={nextTheme} />
                    <button type="submit" class="theme-button">
                      <span class="theme-icon" aria-hidden="true">
                        <Icon name="sun" class="theme-sun" />
                        <Icon name="moon" class="theme-moon" />
                      </span>
                      <span class="visually-hidden theme-label">
                        {props.theme ? `Switch to ${nextTheme} theme` : "Switch colour theme"}
                      </span>
                    </button>
                  </form>
                </nav>
              </div>

              {props.viewer ? (
                <nav class="header-sections" aria-label="Sections">
                  {SECTIONS.map((section) => (
                    <a
                      href={section.href}
                      aria-current={
                        props.current && section.current.test(props.current) ? "page" : undefined
                      }
                    >
                      {section.label}
                    </a>
                  ))}
                  {props.admin ? <a href="/admin" aria-current={props.current === "/admin" ? "page" : undefined}>Admin</a> : null}
                </nav>
              ) : null}
            </header>

            {/* tabindex -1 lets the skip link move focus here, not just the scroll. */}
            <main
              class={props.console ? "page page--console" : "page"}
              id="content"
              tabindex={-1}
            >
              {props.children}
              {/* Inside the page column so it shares the content ruler. Placed after the
                  content: `role="status"` is announced wherever it sits, and the page's
                  h1 stays the first heading in `<main>`. */}
              {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}
            </main>

            {props.console ? null : (
              <SiteFooter docsUrl={props.docsUrl} contactUrl={props.contactUrl} />
            )}

            <dialog class="palette" id="command-palette" aria-label="Command palette">
              <form method="dialog" class="palette-field">
                <Icon name="search" />
                <input type="text" placeholder="Go to, or run a command" aria-label="Command palette" />
                <button type="submit" class="link-button" data-palette-close aria-label="Close">
                  <kbd class="palette-key">esc</kbd>
                </button>
              </form>
              <div class="palette-group">
                <p class="palette-group-title">Go to</p>
                <a class="palette-item" href="/issues" data-palette-item data-label="issues">
                  <Icon name="issue" />Issues<span class="hint">g i</span>
                </a>
                <a class="palette-item" href="/pulls" data-palette-item data-label="pull requests">
                  <Icon name="pull" />Pull requests<span class="hint">g p</span>
                </a>
                <a class="palette-item" href="/" data-palette-item data-label="repositories home">
                  <Icon name="repo" />Repositories<span class="hint">g r</span>
                </a>
                <a class="palette-item" href="/groups" data-palette-item data-label="groups teams">
                  <Icon name="group" />Groups<span class="hint">g g</span>
                </a>
                <a class="palette-item" href="/notifications" data-palette-item data-label="notifications inbox">
                  <Icon name="bell" />Notifications<span class="hint">g n</span>
                </a>
              </div>
              <div class="palette-group">
                <p class="palette-group-title">Actions</p>
                {props.viewer ? (
                  <>
                    <a class="palette-item" href="/new" data-palette-item data-label="new repository create">
                      <Icon name="plus" />New repository<span class="hint">n r</span>
                    </a>
                    <a class="palette-item" href="/new/issue" data-palette-item data-label="new issue create">
                      <Icon name="issue" />New issue<span class="hint">n i</span>
                    </a>
                    <a class="palette-item" href="/settings/tokens" data-palette-item data-label="access tokens settings">
                      <Icon name="moon" />Access tokens<span class="hint">, t</span>
                    </a>
                    <a class="palette-item" href="/settings/profile" data-palette-item data-label="settings profile account">
                      <Icon name="group" />Settings<span class="hint">, s</span>
                    </a>
                  </>
                ) : (
                  <a class="palette-item" href="/login" data-palette-item data-label="sign in login">
                    <Icon name="group" />Sign in<span class="hint">↵</span>
                  </a>
                )}
                {props.admin ? (
                  <a class="palette-item" href="/admin" data-palette-item data-label="admin instance">
                    <Icon name="eye" />Instance admin
                  </a>
                ) : null}
              </div>
              <div class="palette-foot">
                <span class="palette-key">↑</span>
                <span class="palette-key">↓</span>
                <span>move</span>
                <span class="palette-key">↵</span>
                <span>open</span>
                <span class="spacer" />
                <span><span class="palette-key">/</span> or <span class="palette-key">Ctrl K</span> anywhere</span>
              </div>
            </dialog>

          </>
        )}
        {props.bare ? null : (
          <>
            <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
            <script dangerouslySetInnerHTML={{ __html: PALETTE_SCRIPT }} />
          </>
        )}
      </body>
    </html>
  );
}
