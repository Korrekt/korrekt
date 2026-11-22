import type { Child } from "hono/jsx";

import type { ScopeChoice, ShellContext, ShellTab } from "./chrome";
import { LIVE_RELOAD_SCRIPT } from "./reload";
import { type Density, otherDensity } from "./density";
import { Icon, type IconName } from "./icons";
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
        /** Content hash of the console's progressive enhancement. */
        scriptVersion?: string;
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
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dusk" : "light";
  };
  // The framework reads the theme from the attribute, so "follow the system" has to
  // resolve here; the server sends no attribute for it.
  if (!root.dataset.theme) {
    root.dataset.theme = window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dusk"
      : "light";
  }
  var describe = function (theme) {
    if (label) label.textContent = "Switch to " + (theme === "dusk" ? "light" : "dusk") + " theme";
    if (field) field.value = theme === "dusk" ? "light" : "dusk";
  };
  describe(current());
  button.addEventListener("click", function (event) {
    // The cookie is the same one /settings/theme writes, so a reload keeps the choice.
    event.preventDefault();
    var next = current() === "dusk" ? "light" : "dusk";
    root.dataset.theme = next;
    document.cookie = "korrekt_theme=" + next + "; path=/; max-age=31536000; samesite=lax";
    describe(next);
  });
})();
`;

/**
 * The command palette. One overlay, one keystroke, every page. It is deliberately a
 * static list of places, actions and — on a console — the page's own records, all
 * rendered by the server: the filtering is local, so it opens instantly and works on a
 * page whose data never left the server. A menu that has to fetch before it can show
 * anything is a menu nobody uses.
 */
const PALETTE_SCRIPT = `
(function () {
  var dialog = document.getElementById("command-palette");
  if (!dialog || typeof dialog.showModal !== "function") return;
  var field = dialog.querySelector("input");
  // A console page draws its own rows into a hidden group. Moving it into the panel
  // before the items are collected gives the palette a group of records without a
  // second filter or a read: the script only ever sees links the page already held.
  var source = document.querySelector("[data-palette-records]");
  var panel = dialog.querySelector(".palette__panel");
  if (source && panel) {
    var group = source.querySelector(".palette__group");
    var anchor = panel.querySelector(".palette__group");
    if (group && group.querySelector("[data-palette-item]")) {
      // The mock puts the records between the places and the commands.
      if (anchor) anchor.parentNode.insertBefore(group, anchor.nextSibling);
      else panel.insertBefore(group, dialog.querySelector(".palette__foot"));
    }
    source.remove();
  }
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
    // A heading with nothing under it is noise, so an emptied group goes too. The
    // records group never exists on a page with no rows, so this is its other edge.
    dialog.querySelectorAll(".palette__group").forEach(function (group) {
      group.hidden = !group.querySelector("[data-palette-item]:not([hidden])");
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
    if (event.defaultPrevented) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !typing) {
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
 * The header's menus are `<details>`, so they open and close with no script. This adds
 * only what a floating panel owes the reader: a click anywhere else closes it, and Escape
 * closes it and returns focus to the trigger. The shape is the palette's: one listener on
 * the document, not one per menu.
 */
const MENU_SCRIPT = `
(function () {
  var menus = Array.prototype.slice.call(document.querySelectorAll("details.menu"));
  if (!menus.length) return;

  function close(menu, restore) {
    if (!menu.open) return;
    menu.open = false;
    if (!restore) return;
    var trigger = menu.querySelector("summary");
    if (trigger) trigger.focus();
  }

  document.addEventListener("click", function (event) {
    menus.forEach(function (menu) {
      if (menu.open && !menu.contains(event.target)) close(menu, false);
    });
  });
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    menus.forEach(function (menu) {
      if (menu.open) close(menu, true);
    });
  });
})();
`;

/**
 * Markdown writing, GitHub-shaped: a formatting bar, Write/Preview tabs, and an
 * ordinary textarea that still submits Markdown. The preview is rendered by the
 * same server function that renders comments, so the two cannot disagree.
 */
const MARKDOWN_SCRIPT = `
(function () {
  var editors = document.querySelectorAll("[data-markdown-editor]");
  if (!editors.length) return;
  var sequence = new WeakMap();

  function changed(textarea) {
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function wrap(textarea, before, after, placeholder) {
    var start = textarea.selectionStart;
    var end = textarea.selectionEnd;
    var selected = textarea.value.slice(start, end) || placeholder;
    textarea.value = textarea.value.slice(0, start) + before + selected + after + textarea.value.slice(end);
    textarea.focus();
    textarea.selectionStart = start + before.length;
    textarea.selectionEnd = start + before.length + selected.length;
    changed(textarea);
  }

  function prefixLines(textarea, prefix) {
    var value = textarea.value;
    var start = textarea.selectionStart;
    var end = textarea.selectionEnd;
    var newline = String.fromCharCode(10);
    var lineStart = value.lastIndexOf(newline, start - 1) + 1;
    var lineEnd = value.indexOf(newline, end);
    if (lineEnd === -1) lineEnd = value.length;
    var block = value.slice(lineStart, lineEnd);
    var next = block.split(newline).map(function (line, index) {
      return (typeof prefix === "function" ? prefix(index) : prefix) + line;
    }).join(newline);
    textarea.value = value.slice(0, lineStart) + next + value.slice(lineEnd);
    textarea.focus();
    textarea.selectionStart = lineStart;
    textarea.selectionEnd = lineStart + next.length;
    changed(textarea);
  }

  function format(textarea, action) {
    if (action === "bold") wrap(textarea, "**", "**", "bold text");
    else if (action === "italic") wrap(textarea, "_", "_", "italic text");
    else if (action === "heading") prefixLines(textarea, "## ");
    else if (action === "quote") prefixLines(textarea, "> ");
    else if (action === "list") prefixLines(textarea, "- ");
    else if (action === "list-ordered") prefixLines(textarea, function (index) { return index + 1 + ". "; });
    else if (action === "link") wrap(textarea, "[", "](https://)", "link text");
    else if (action === "code") {
      var start = textarea.selectionStart;
      var end = textarea.selectionEnd;
      var selected = textarea.value.slice(start, end);
      var newline = String.fromCharCode(10);
      var tick = String.fromCharCode(96);
      if (selected.indexOf(newline) !== -1) {
        wrap(textarea, tick + tick + tick + newline, newline + tick + tick + tick, "code");
      } else {
        wrap(textarea, tick, tick, "code");
      }
    }
  }

  Array.prototype.forEach.call(editors, function (editor) {
    var textarea = editor.querySelector("textarea");
    var previewPane = editor.querySelector('[data-md-pane="preview"]');
    if (!textarea || !previewPane) return;
    var modes = editor.querySelectorAll("[data-md-mode]");
    var tools = editor.querySelectorAll("[data-md-action]");
    var timer = 0;

    function renderPreview() {
      var ticket = (sequence.get(editor) || 0) + 1;
      sequence.set(editor, ticket);
      previewPane.innerHTML = '<p class="muted">Rendering...</p>';
      fetch("/markdown/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: textarea.value }),
      })
        .then(function (response) {
          if (!response.ok) throw new Error("preview");
          return response.text();
        })
        .then(function (html) {
          if (sequence.get(editor) !== ticket) return;
          previewPane.innerHTML = html || '<p class="muted">Nothing to preview.</p>';
        })
        .catch(function () {
          if (sequence.get(editor) !== ticket) return;
          previewPane.textContent = "The preview could not be rendered.";
        });
    }

    function setMode(next) {
      Array.prototype.forEach.call(modes, function (button) {
        button.setAttribute(
          "aria-selected",
          button.getAttribute("data-md-mode") === next ? "true" : "false",
        );
      });
      Array.prototype.forEach.call(editor.querySelectorAll("[data-md-pane]"), function (pane) {
        pane.hidden = pane.getAttribute("data-md-pane") !== next;
      });
      if (next === "preview") renderPreview();
      else textarea.focus();
    }

    Array.prototype.forEach.call(modes, function (button) {
      button.addEventListener("click", function () {
        setMode(button.getAttribute("data-md-mode") || "write");
      });
    });

    Array.prototype.forEach.call(tools, function (button) {
      button.addEventListener("mousedown", function (event) { event.preventDefault(); });
      button.addEventListener("click", function () {
        setMode("write");
        format(textarea, button.getAttribute("data-md-action") || "");
      });
    });

    textarea.addEventListener("keydown", function (event) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      var key = event.key.toLowerCase();
      if (key === "b") { event.preventDefault(); format(textarea, "bold"); }
      else if (key === "i") { event.preventDefault(); format(textarea, "italic"); }
      else if (key === "k") { event.preventDefault(); format(textarea, "link"); }
    });

    textarea.addEventListener("invalid", function () {
      // An empty required body in Preview would otherwise make the browser try to
      // focus a hidden control.
      setMode("write");
      textarea.focus();
    });

    textarea.addEventListener("input", function () {
      if (previewPane.hidden) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(renderPreview, 180);
    });
  });
})();
`;

/**
 * The top level is a tree, not a list of links: these are the places the product has, in
 * the order they matter. A section is marked current here rather than by each page, so a
 * page cannot forget and a link cannot appear twice.
 */
const SECTIONS: { href: string; label: string; icon: IconName; current: RegExp }[] = [
  { href: "/", label: "Repositories", icon: "repo", current: /^\/$/ },
  { href: "/issues", label: "Issues", icon: "issue", current: /^\/issues(\/|$)/ },
  { href: "/pulls", label: "Pull requests", icon: "pull", current: /^\/pulls(\/|$)/ },
  { href: "/groups", label: "Groups", icon: "group", current: /^\/groups(\/|$)/ },
  {
    href: "/notifications",
    label: "Notifications",
    icon: "bell",
    current: /^\/notifications(\/|$)/,
  },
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
  /** Content hash of the design framework, which loads before app.css. */
  frameworkVersion?: string;
  /** Content hash of the console's progressive enhancement; absent omits the script. */
  scriptVersion?: string;
  /** The code the server was started from, so a stale page can be told from a stale build. */
  build?: string;
  /** Development only: reload this tab when the server's build stamp moves. */
  liveReload?: boolean;
  /** `undefined` means "follow the operating system". */
  theme?: "light" | "dusk";
  /** Row density; absent is dense, the framework's default (README, Decisions locked). */
  density?: Density;
  /** Where the header toggle sends you back to. */
  next?: string;
  /** Content hash of the viewer's avatar; absent falls back to the generated tile. */
  viewerAvatar?: string;
  /** True when the viewer has unread notification threads; draws the header's dot. */
  viewerUnread?: boolean;
  /** Where the footer's Docs and Contact go, when an operator has their own. */
  docsUrl?: string;
  contactUrl?: string;
  /** What the place is, named beside the logo (`octocat / widgets`). */
  context?: ShellContext;
  /** The places the scope picker can switch to, computed by the renderer. */
  scopes?: ScopeChoice[];
  /** What that place owns, drawn as the second row instead of the section menu. */
  tabs?: ShellTab[];
  children?: Child;
}) {
  const title = props.title ? `${props.title} · Korrekt` : "Korrekt";
  // With System as the choice the server cannot know what the toggle should point at;
  // this is the answer without JavaScript, and the script corrects it on load.
  const nextTheme = props.theme === "dusk" ? "light" : "dusk";
  const density = props.density ?? "dense";

  return (
    <html lang="en" data-theme={props.theme} data-density={density}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta name="theme-color" content="#000000" />
        <title>{title}</title>
        <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" />
        {/* The version is the file's hash, not a number someone has to remember to bump:
            a stale stylesheet was served for exactly as long as the number was stale. */}
        {/* The framework first: it owns the tokens, the shell and the page scaffolding
            (0059). `app.css` follows and carries only what the product adds — prose,
            code, diffs and the console — so a ported page and its mock share one sheet. */}
        {props.frameworkVersion ? (
          <link rel="stylesheet" href={`/assets/framework.css?v=${props.frameworkVersion}`} />
        ) : null}
        <link rel="stylesheet" href={`/assets/app.css?v=${props.cssVersion ?? "0"}`} />
        {/* Progressive enhancement only: without it the upload zone is still a label for
            the native picker, and the editor is still a form with its server-drawn message. */}
        {props.scriptVersion ? (
          <script src={`/assets/console.js?v=${props.scriptVersion}`} defer></script>
        ) : null}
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
            <header class="header">
              <div class="header__top wrap">
                <a class="brand" href="/" aria-label="Korrekt">
                  <span class="brand__mark">K</span>
                  <span class="brand__word">Korrekt</span>
                </a>

                {/* The scope you are in, next to the logo, and the way out of it. The pill
                    used to be a link with a chevron, which promised a menu that did not
                    exist; it is a menu, and the panel is the list of scopes. */}
                {props.scopes && props.scopes.length > 0 ? (
                  <details class="menu scope">
                    <summary class="menu__trigger context">
                      <Icon name={props.context?.icon ?? "globe"} size={17} />
                      {props.context ? (
                        <>
                          <span class="context__name">{props.context.owner}</span>
                          {props.context.leaf ? (
                            <>
                              <span class="context__sep">/</span>
                              <span class="context__leaf">{props.context.leaf}</span>
                            </>
                          ) : null}
                        </>
                      ) : (
                        <span class="context__leaf">All repositories</span>
                      )}
                      <Icon name="chevron-down" size={16} class="context__chev" />
                    </summary>
                    <div class="menu__panel scope__panel">
                      <p class="menu__label">Scope</p>
                      <div class="menu__group">
                        {props.scopes.map((scope) => (
                          <a
                            class="menu__item"
                            href={scope.href}
                            aria-current={scope.current ? "page" : undefined}
                          >
                            <Icon name={scope.icon} size={16} />
                            <span>{scope.label}</span>
                            {scope.locked ? (
                              <span class="scope__lock" aria-label="Private repository">
                                <Icon name="lock" size={14} />
                              </span>
                            ) : null}
                            {scope.current ? (
                              <span class="scope__check" aria-label="Current scope">
                                <Icon name="check" size={16} />
                              </span>
                            ) : null}
                          </a>
                        ))}
                      </div>
                    </div>
                  </details>
                ) : null}

                <form class="search" method="get" action="/search" role="search">
                  <span class="search__icon" aria-hidden="true">
                    <Icon name="search" size={18} />
                  </span>
                  <input
                    type="search"
                    name="q"
                    placeholder="Search repositories, issues, people"
                    aria-label="Search"
                  />
                  <kbd>/</kbd>
                </form>

                <div class="header__tools">
                  {props.viewer ? (
                    // "New" is a menu, not a link: the thing you want to create is not
                    // always a repository.
                    <details class="menu">
                      <summary class="menu__trigger icon-btn" aria-label="Create new">
                        <Icon name="plus" size={20} />
                      </summary>
                      <div class="menu__panel">
                        <a
                          class="menu__item"
                          href="/new"
                          aria-current={props.current === "/new" ? "page" : undefined}
                        >
                          <Icon name="repo" />
                          <span>New repository</span>
                        </a>
                        <a
                          class="menu__item"
                          href="/new/issue"
                          aria-current={props.current === "/new/issue" ? "page" : undefined}
                        >
                          <Icon name="issue" />
                          <span>New issue</span>
                        </a>
                        <a
                          class="menu__item"
                          href="/groups/new"
                          aria-current={props.current === "/groups/new" ? "page" : undefined}
                        >
                          <Icon name="group" />
                          <span>New group</span>
                        </a>
                      </div>
                    </details>
                  ) : null}

                  {/* The dot is a colour, so it cannot be the only carrier of the fact
                      (README, Accessibility): the link's name says what it means. */}
                  <a
                    class="icon-btn"
                    href="/notifications"
                    aria-label={props.viewerUnread ? "Notifications, unread" : "Notifications"}
                  >
                    <Icon name="bell" size={20} />
                    {props.viewerUnread ? <span class="icon-btn__dot" aria-hidden="true" /> : null}
                  </a>

                  {/* The palette is the keyboard door to the whole product; the button is
                      for people who have not learned the shortcut yet. */}
                  <button type="button" class="icon-btn palette-open" aria-label="Command palette">
                    <Icon name="search" size={20} />
                  </button>

                  {/* The theme is not about being signed in: a visitor gets it too. */}
                  <form class="theme-toggle" method="post" action="/settings/theme">
                    <input type="hidden" name="next" value={props.next ?? "/"} />
                    <input type="hidden" name="theme" value={nextTheme} />
                    <button type="submit" class="icon-btn theme-switch">
                      <span aria-hidden="true">
                        <Icon name="sun" size={20} class="theme-sun" />
                        <Icon name="moon" size={20} class="theme-moon" />
                      </span>
                      <span class="visually-hidden theme-label">
                        {props.theme ? `Switch to ${nextTheme} theme` : "Switch colour theme"}
                      </span>
                    </button>
                  </form>

                  {props.viewer ? (
                    <details class="menu">
                      <summary class="menu__trigger me avatar-btn" aria-label="Your account">
                        <Avatar login={props.viewer.login} size={34} version={props.viewerAvatar} />
                      </summary>
                      <div class="menu__panel">
                        <div class="menu__group">
                          <p class="menu__label">{props.viewer.login}</p>
                          <a
                            class="menu__item"
                            href={`/users/${props.viewer.login}`}
                            aria-current={
                              props.current === `/users/${props.viewer.login}` ? "page" : undefined
                            }
                          >
                            Your profile
                          </a>
                          <a
                            class="menu__item"
                            href="/"
                            aria-current={props.current === "/" ? "page" : undefined}
                          >
                            Your repositories
                          </a>
                          <a
                            class="menu__item"
                            href="/groups"
                            aria-current={props.current === "/groups" ? "page" : undefined}
                          >
                            Your groups
                          </a>
                          <a
                            class="menu__item"
                            href="/settings/profile"
                            aria-current={
                              props.current === "/settings/profile" ? "page" : undefined
                            }
                          >
                            Settings
                          </a>
                          <a
                            class="menu__item"
                            href="/settings/tokens"
                            aria-current={props.current === "/settings/tokens" ? "page" : undefined}
                          >
                            Access tokens
                          </a>
                        </div>
                        <div class="menu__group">
                          {/* Density is a display preference like the theme, so it is set
                              with a form post: no script decides how tall a row is. The
                              button names the choice in force and the one it submits. */}
                          <form method="post" action="/settings/density">
                            <input type="hidden" name="next" value={props.next ?? "/"} />
                            <input type="hidden" name="density" value={otherDensity(density)} />
                            <button class="menu__item" type="submit">
                              {density === "comfortable" ? "Comfortable" : "Dense"} rows — switch to{" "}
                              {otherDensity(density)}
                            </button>
                          </form>
                          <form method="post" action="/logout">
                            <button class="menu__item" type="submit">
                              Sign out
                            </button>
                          </form>
                        </div>
                      </div>
                    </details>
                  ) : (
                    <a class="btn btn--sm" href="/login">
                      Sign in
                    </a>
                  )}
                </div>
              </div>

              {props.tabs ? (
                // The place owns this row: a repository's own tabs, in the same black
                // strip as the section menu, rather than a second row on paper below it.
                <nav class="header__bottom wrap" aria-label="Sections">
                  <div class="tabs">
                    {props.tabs.map((tab) => (
                      <a
                        class="tab"
                        href={tab.href}
                        aria-current={tab.current ? "page" : undefined}
                      >
                        <Icon name={tab.icon} size={18} />
                        <span>{tab.label}</span>
                        {typeof tab.count === "number" ? (
                          <span class="tab__count num">{tab.count}</span>
                        ) : null}
                      </a>
                    ))}
                  </div>
                </nav>
              ) : props.viewer ? (
                <nav class="header__bottom wrap" aria-label="Sections">
                  <div class="tabs">
                    {SECTIONS.map((section) => (
                      <a
                        class="tab"
                        href={section.href}
                        aria-current={
                          props.current && section.current.test(props.current) ? "page" : undefined
                        }
                      >
                        <Icon name={section.icon} size={18} />
                        <span>{section.label}</span>
                      </a>
                    ))}
                    {props.admin ? (
                      <a
                        class="tab"
                        href="/admin"
                        aria-current={props.current === "/admin" ? "page" : undefined}
                      >
                        <Icon name="shield" size={18} />
                        <span>Admin</span>
                      </a>
                    ) : null}
                  </div>
                </nav>
              ) : null}
            </header>

            {/* tabindex -1 lets the skip link move focus here, not just the scroll. */}
            <main
              class={props.console ? "page page--console" : "wrap page"}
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

            <dialog class="palette-dialog" id="command-palette" aria-label="Command palette">
              <div class="palette__panel">
                <form method="dialog" class="palette__field">
                  <Icon name="search" />
                  <input
                    type="text"
                    placeholder="Go to, or run a command"
                    aria-label="Command palette"
                  />
                  <button type="submit" class="btn btn--link" data-palette-close aria-label="Close">
                    <kbd class="key">esc</kbd>
                  </button>
                </form>
                <div class="palette__group">
                  <p class="palette__group-title">Go to</p>
                  <a class="palette__item" href="/issues" data-palette-item data-label="issues">
                    <Icon name="issue" />
                    Issues<span class="hint">g i</span>
                  </a>
                  <a
                    class="palette__item"
                    href="/pulls"
                    data-palette-item
                    data-label="pull requests"
                  >
                    <Icon name="pull" />
                    Pull requests<span class="hint">g p</span>
                  </a>
                  <a
                    class="palette__item"
                    href="/"
                    data-palette-item
                    data-label="repositories home"
                  >
                    <Icon name="repo" />
                    Repositories<span class="hint">g r</span>
                  </a>
                  <a
                    class="palette__item"
                    href="/groups"
                    data-palette-item
                    data-label="groups teams"
                  >
                    <Icon name="group" />
                    Groups<span class="hint">g g</span>
                  </a>
                  <a
                    class="palette__item"
                    href="/notifications"
                    data-palette-item
                    data-label="notifications inbox"
                  >
                    <Icon name="bell" />
                    Notifications<span class="hint">g n</span>
                  </a>
                </div>
                <div class="palette__group">
                  <p class="palette__group-title">Actions</p>
                  {props.viewer ? (
                    <>
                      <a
                        class="palette__item"
                        href="/new"
                        data-palette-item
                        data-label="new repository create"
                      >
                        <Icon name="plus" />
                        New repository<span class="hint">n r</span>
                      </a>
                      <a
                        class="palette__item"
                        href="/new/issue"
                        data-palette-item
                        data-label="new issue create"
                      >
                        <Icon name="issue" />
                        New issue<span class="hint">n i</span>
                      </a>
                      <a
                        class="palette__item"
                        href="/settings/tokens"
                        data-palette-item
                        data-label="access tokens settings"
                      >
                        <Icon name="key" />
                        Access tokens<span class="hint">, t</span>
                      </a>
                      <a
                        class="palette__item"
                        href="/settings/profile"
                        data-palette-item
                        data-label="settings profile account"
                      >
                        <Icon name="gear" />
                        Settings<span class="hint">, s</span>
                      </a>
                    </>
                  ) : (
                    <a
                      class="palette__item"
                      href="/login"
                      data-palette-item
                      data-label="sign in login"
                    >
                      <Icon name="user" />
                      Sign in<span class="hint">↵</span>
                    </a>
                  )}
                  {props.admin ? (
                    <a
                      class="palette__item"
                      href="/admin"
                      data-palette-item
                      data-label="admin instance"
                    >
                      <Icon name="shield" />
                      Instance admin
                    </a>
                  ) : null}
                </div>
                <div class="palette__foot">
                  <span class="key">↑</span>
                  <span class="key">↓</span>
                  <span>move</span>
                  <span class="key">↵</span>
                  <span>open</span>
                  <span class="spacer" />
                  <span>
                    <span class="key">/</span> or <span class="key">Ctrl K</span> anywhere
                  </span>
                </div>
              </div>
            </dialog>
          </>
        )}
        {props.bare ? null : (
          <>
            <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
            <script dangerouslySetInnerHTML={{ __html: PALETTE_SCRIPT }} />
            <script dangerouslySetInnerHTML={{ __html: MENU_SCRIPT }} />
            <script dangerouslySetInnerHTML={{ __html: MARKDOWN_SCRIPT }} />
          </>
        )}
        {/* Development only (0066): a server that has picked up an edit leaves the open tab
            showing yesterday's page, which reads as "my change did nothing". The sign-in
            page gets it too, because that is the page most likely to be open mid-change. */}
        {props.liveReload && props.build ? (
          <script dangerouslySetInnerHTML={{ __html: LIVE_RELOAD_SCRIPT }} />
        ) : null}
      </body>
    </html>
  );
}
