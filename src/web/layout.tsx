import type { Child } from "hono/jsx";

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

export function Layout(props: {
  title?: string;
  viewer?: { login: string } | null;
  flash?: string;
  bare?: boolean;
  /** `undefined` means "follow the operating system". */
  theme?: "light" | "dark";
  children?: Child;
}) {
  const title = props.title ? `${props.title} · Korrekt` : "Korrekt";

  return (
    <html lang="en" data-theme={props.theme}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <link rel="stylesheet" href="/assets/app.css?v=43" />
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
            <header class="site-header">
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
                    <a href="/new">New</a>
                    <a href="/issues">Issues</a>
                    <a href="/pulls">Pull requests</a>
                    <a href="/groups">Groups</a>
                    <a href="/notifications">Notifications</a>
                    <details class="account-menu">
                      <summary class="account-summary">
                        <span class="avatar" aria-hidden="true">
                          {props.viewer.login.slice(0, 1).toUpperCase()}
                        </span>
                        <span>{props.viewer.login}</span>
                      </summary>
                      <div class="account-panel">
                        <a href={`/users/${props.viewer.login}`}>Your profile</a>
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
              </nav>
            </header>

            {props.flash ? (
              <div class="status-message" role="status">
                {props.flash}
              </div>
            ) : null}

            {/* tabindex -1 lets the skip link move focus here, not just the scroll. */}
            <main class="page" id="content" tabindex={-1}>
              {props.children}
            </main>

            <footer class="site-footer">
              <span>Korrekt</span>
              <span>Correct, we build.</span>
            </footer>
          </>
        )}
      </body>
    </html>
  );
}
