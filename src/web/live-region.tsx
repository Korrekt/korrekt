import { Icon } from "./icons";
import { LIVE_CONSOLE_SCRIPT } from "./live-script";

/**
 * The change feed a page watches (0096, 0098). `href` is the stream the page opens and `at`
 * is the watermark this document was drawn from, so the first event can say "you are
 * already stale" without a second read.
 *
 * The console and the board draw the same three pieces: the two attributes on the page's
 * own root, one notice row a stale page raises, and the script that compares them. They
 * live here so a page with a list and a page that is a board cannot drift apart.
 */
export interface ConsoleLive {
  href: string;
  at: string;
}

export function liveAttributes(live?: ConsoleLive) {
  return live ? { "data-live-href": live.href, "data-live-at": live.at } : {};
}

/** Hidden until the feed hears a change: a page with a draft raises this, never a reload. */
export function LiveNotice() {
  return (
    <p class="notice notice--brand console-live" data-live-notice role="status" hidden>
      <Icon name="history" size={15} />
      <span>This page is out of date — another change landed.</span>
      <button class="btn btn--sm" type="button" data-live-reload>
        Reload
      </button>
    </p>
  );
}

export function LiveScript() {
  return <script dangerouslySetInnerHTML={{ __html: LIVE_CONSOLE_SCRIPT }} />;
}
