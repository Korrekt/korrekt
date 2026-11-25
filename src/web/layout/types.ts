import type { Child } from "hono/jsx";

import type { ScopeChoice, ShellContext, ShellTab } from "../chrome";

/**
 * What a page tells the shell. It is one type rather than a type per part because the parts
 * are one page: the header, the palette and the scripts all read the same answer.
 */
export type LayoutProps = {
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
};
