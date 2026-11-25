import type { Child } from "hono/jsx";

import type { ScopeChoice, ShellContext, ShellTab } from "../chrome";
import { LIVE_RELOAD_SCRIPT } from "../reload";
import type { IconName } from "../icons";
import { Avatar, SiteFooter, StatusMessage } from "../pages";
import { CommandPalette } from "./palette";
import { ShellHeader } from "./header";
import { MARKDOWN_SCRIPT } from "./markdown";
import { MENU_SCRIPT, PALETTE_SCRIPT, THEME_SCRIPT } from "./scripts";
import type { LayoutProps } from "./types";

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

export function Layout(props: LayoutProps) {
  const title = props.title ? `${props.title} · Korrekt` : "Korrekt";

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
            <ShellHeader {...props} />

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
            <CommandPalette {...props} />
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
