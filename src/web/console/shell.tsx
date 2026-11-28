import type { Child } from "hono/jsx";

import { Icon, type IconName } from "../icons";
import { CONSOLE_SPLIT_SCRIPT } from "./console-script";
import { LiveNotice, LiveScript, liveAttributes } from "../live-region";
import { FilterToggle } from "../pages";

/**
 * The console view (D51).
 *
 * Not a page with a wide table: three panes on one screen, the record you picked in the
 * middle and the record itself on the right. Selection is a query parameter, so the view
 * works with scripting off, a link is shareable, and the list never disappears while you
 * read. Nothing here is specific to issues or pulls — the shell takes three panes and a
 * status line, and each page fills them with its own thing.
 *
 * The markup is the framework's console (`docs/contributor/design/mocks/console-*.html`),
 * so the product cannot drift from its own reference one class at a time.
 */

export type { ConsoleLive } from "../live-region";
import type { ConsoleLive } from "../live-region";

/** One row the palette can jump to, copied from the list the page already drew. */
export interface PaletteRecord {
  href: string;
  number: number;
  /** `owner/name` when the palette's rows come from more than one repository (0112). */
  prefix?: string;
  title: string;
  /** The word in the mock's right-hand hint: open, closed, merged or draft. */
  hint: string;
  glyph: { class: string; name: IconName; label: string };
}

export interface ConsoleShellProps {
  rail: Child;
  bar: Child;
  tabs?: Child;
  /** The view switcher, drawn where the tabs sit in the list console (0097). */
  viewSwitch?: Child;
  list: Child;
  /** The middle pane's own class: the code page adds `.code` so each child is a line. */
  listClass?: string;
  /** The commit console keeps the wider rail and record pane the mock draws. */
  wide?: boolean;
  /**
   * The record pane is the place the record is read: its conversation, its reply, its
   * facts. `console--thread` splits the width left by the rail evenly between the list and
   * that pane, so neither is the narrow one. Below 1180 the rail becomes the `Filters`
   * disclosure in the bar, because filtering must not become URL-only.
   */
  thread?: boolean;
  /**
   * The issue console's four arrangements of one list (0097). The shell is the same one:
   * the rail, the bar, the record pane and the foot do not move when the view does, so
   * this class only changes what the middle column stacks. It carries `console--thread`
   * as well — the rail's `Filters` disclosure and the strip below the bar are that
   * layout's rules, and a view that loses its filters to the width is a picture of an
   * arbitrary subset.
   */
  views?: boolean;
  /**
   * A record is selected. Below 900px there is no room for the list and the pane at once,
   * so this class makes the pane the page; the back link is where the list comes back.
   */
  reading?: boolean;
  /** Nothing is selected and the list is a wall: let it have the record pane's width. */
  wideRecords?: boolean;
  /** Where the back link returns to — the same list, without `selected`. */
  backHref?: string;
  backLabel?: string;
  side: Child;
  foot: Child;
  /**
   * The page's own rows, offered to the palette as a group of their own. They are the
   * same rows the list draws, so the palette filters what is on screen and never reads
   * anything. The title is the page's own name: the mock says "Issues" on the issues
   * console, and the pulls console says "Pull requests" because that is what its rows are.
   */
  records?: { title: string; rows: PaletteRecord[] };
  /**
   * The console watches its records and shows another writer's change (0096). Omitted
   * when the page could not read a watermark, which is the whole feature failing quietly:
   * no stream, no script, a page that still works.
   */
  live?: ConsoleLive;
}

/** The two handles the records console offers (0114), with the widths it was drawn at. */
function Splits(props: { wide: boolean }) {
  const rail = props.wide ? 260 : 244;
  const side = props.wide ? 400 : 380;
  return (
    <>
      <div
        class="console-split console-split--rail"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the filters"
        aria-valuemin={180}
        aria-valuemax={420}
        aria-valuenow={rail}
        tabindex={0}
        data-console-split="rail"
      />
      <div
        class="console-split console-split--side"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the record"
        aria-valuemin={280}
        aria-valuemax={560}
        aria-valuenow={side}
        tabindex={0}
        data-console-split="side"
      />
    </>
  );
}

export function ConsoleShell(props: ConsoleShellProps) {
  const classes = ["console"];
  // A board with nothing selected has no use for the record pane: the wall is the page, and
  // a fifth of the window spent saying "no record is selected" is a fifth of the columns
  // given away. The pane returns the moment a card is picked.
  if (props.wideRecords) classes.push("console--wide-records");
  if (props.views) classes.push("console--thread", "console--views");
  else if (props.thread) classes.push("console--thread");
  else if (props.wide) classes.push("console--wide");
  if (props.reading && (props.thread || props.views)) {
    classes.push("console--reading");
  }
  const shell = classes.join(" ");
  // The rail steps behind the bar's control in both layouts; the strip and the label are
  // the same component, so the arrangement differs and the behaviour does not.
  const disclosure = props.thread === true || props.views === true;

  // The views console is the one a reader spends a session in — the wall, the list and the
  // record — so it is the one whose halves are theirs to size. The handles are drawn only
  // once the script claims them; without it the widths are the framework's defaults.
  const resizable = props.views === true;
  return (
    <div class={shell} data-console {...liveAttributes(props.live)}>
      {resizable ? <Splits wide={props.wide === true} /> : null}
      {/* Below 1180 the thread drops the rail column; this checkbox, with the label in
      the bar, brings it back as a strip. It is the desk's disclosure, reused: the
      checkbox is the state, the label is the button, and no script is involved. Above
      1180 the rail is a column and neither is drawn. */}
      {disclosure ? (
        <input class="visually-hidden console-filters" type="checkbox" id="console-filters" />
      ) : null}
      {/* The rail is the desk's first column above 1180. The strip below is the same
      content inside the records column, under the bar, so the narrow layout can open the
      filters beneath the control that opened them. The narrow rule hides `> .console-rail`
      (this direct child) and shows the strip; the other is `display: none` at all widths,
      so it adds no links or tab stops. */}
      <aside class="console-rail" aria-label="Filters">
        {props.rail}
      </aside>
      {/* Without tabs the list is the grid's second child; naming that shape keeps the
      `1fr` row from being an empty third row the list never reaches. */}
      <section
        class={props.tabs ? "console-main" : "console-main console-main--no-tabs"}
        aria-label="Records"
      >
        <div class="console-bar">
          {disclosure ? (
            <FilterToggle detached id="console-filters" label="Filters" openLabel="Hide filters" />
          ) : null}
          {props.bar}
          {/* Hidden until the feed hears a change (0096): a page with no feed never draws
          it, and a page with one draws it only when there is a draft a reload would
          throw away. Its row is the bar's own, below the controls. */}
          {props.live ? <LiveNotice /> : null}
        </div>
        {disclosure ? (
          <aside class="console-rail console-rail--strip" aria-label="Filters">
            {props.rail}
          </aside>
        ) : null}
        {props.viewSwitch ? <div class="view-switch">{props.viewSwitch}</div> : null}
        {props.tabs ? <div class="console-tabs">{props.tabs}</div> : null}
        <div class={props.listClass ? `console-list ${props.listClass}` : "console-list"}>
          {props.list}
        </div>
      </section>
      <aside class="console-side" aria-label="Record">
        {/* The pane's own shape while the record is on its way (0114). It is in the markup
        for every views console and drawn by the board's script alone, so a console whose
        list is a list never has a skeleton it will not use. */}
        {resizable ? (
          <div class="record-skeleton" data-record-skeleton hidden>
            <span class="visually-hidden">Loading the record…</span>
            <span class="record-skeleton__bar record-skeleton__bar--title" />
            <span class="record-skeleton__bar" />
            <span class="record-skeleton__bar" />
            <span class="record-skeleton__bar record-skeleton__bar--short" />
          </div>
        ) : null}
        {props.reading && props.backHref ? (
          <a class="con__back" href={props.backHref}>
            <Icon name="arrow-left" size={15} />
            {props.backLabel ?? "Back to list"}
          </a>
        ) : null}
        {props.side}
      </aside>
      <footer class="console-foot" role="status">
        {props.foot}
      </footer>
      {/* Hidden until the palette's script moves the group into the dialog. No rows, no
      group: the palette draws what this page holds, never an empty heading. */}
      {props.records && props.records.rows.length > 0 ? (
        <div hidden data-palette-records>
          <div class="palette__group">
            <p class="palette__group-title">{props.records.title}</p>
            {props.records.rows.map((row) => (
              <a
                class="palette__item"
                href={row.href}
                data-palette-item
                data-label={`${row.prefix ?? ""}#${row.number} ${row.title} ${row.hint}`}
              >
                <span class={row.glyph.class} aria-label={row.glyph.label}>
                  <Icon name={row.glyph.name} size={16} />
                </span>
                {row.prefix ?? ""}#{row.number} {row.title}
                <span class="hint">{row.hint}</span>
              </a>
            ))}
          </div>
        </div>
      ) : null}
      <script
        dangerouslySetInnerHTML={{
          // The file tree is as tall as the repository; the row the reader is on can be
          // far below the fold. Bring it into the rail's own scroll, not the page's.
          __html: `(function () {
  var rail = document.querySelector(".console-rail");
  if (!rail) return;
  var active = rail.querySelector('.rail-link[aria-current="page"]');
  if (!active) return;
  var box = rail.getBoundingClientRect();
  var row = active.getBoundingClientRect();
  if (row.top < box.top || row.bottom > box.bottom) {
    rail.scrollTop = active.offsetTop - rail.clientHeight / 2;
  }
})();`,
        }}
      />
      {resizable ? <script dangerouslySetInnerHTML={{ __html: CONSOLE_SPLIT_SCRIPT }} /> : null}
      {props.live ? <LiveScript /> : null}
    </div>
  );
}
