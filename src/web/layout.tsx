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
        <link rel="stylesheet" href="/assets/app.css?v=78" />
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
            <main class="page" id="content" tabindex={-1}>
              {props.children}
              {/* Inside the page column so it shares the content ruler. Placed after the
                  content: `role="status"` is announced wherever it sits, and the page's
                  h1 stays the first heading in `<main>`. */}
              {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}
            </main>

            <SiteFooter docsUrl={props.docsUrl} contactUrl={props.contactUrl} />
          </>
        )}
        {props.bare ? null : <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />}
      </body>
    </html>
  );
}
