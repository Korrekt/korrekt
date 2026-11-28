import { Icon } from "../icons";
import type { BoardCard, BoardColumnData, BoardColumnSpec, BoardGroup } from "./board-data";
import { ageDays, NEGLECT_DAYS } from "./board-data";
import { BOARD_SCRIPT } from "./board-script";
import { priorityPill } from "./views-data";

/**
 * The board as the design draws it (0114): seven dense columns of one-line cards, a wall at
 * a wide window and the strip every other board is below 1100px.
 *
 * A card is moved by dragging it or, with the keyboard, by focusing it and pressing Left or
 * Right. Both submit the card's own status form — the console's write path, with the page
 * this is (0112) as `return_to` — so the board is a reading of the issue list, not a second
 * store. `Done` takes neither: closing the issue is what puts a card there, and the board
 * says so instead of letting a drop vanish.
 *
 * A click is not a move: it follows the card's own link, which in a console selects the
 * record beside the wall. The two gestures are told apart in the script — a drag that has
 * started cancels the click that would follow it.
 */

export interface BoardProps {
  groups: BoardGroup[];
  /** Epoch seconds of the injected clock, so an age is testable and never the wall's. */
  now: number;
  /** The page a write returns to: the filters and the grouping it was read with. */
  returnTo: string;
  /** The reader may write the repository a card came from; otherwise the board is drawn. */
  canWrite: boolean;
  /** Cards name their repository unless the lane head above them already does. */
  showRepo: boolean;
  /** `/board` is a page whose h1 is the title, so its columns hang from h2. */
  page?: boolean;
  /**
   * The wall sits in the console's records pane rather than a page of its own (0114). The
   * pane is what the window left, so the columns keep a readable minimum and the pane
   * scrolls sideways; the chrome above the wall stays empty, because the console bar
   * already carries the switcher and the filters are the rail.
   */
  pane?: boolean;
  /** The card the console's record pane is showing, so the wall marks where the reader is. */
  selected?: { number: number; repo?: string };
}

function ageText(card: BoardCard, now: number): { text: string; neglect: boolean } {
  const days = ageDays(card, now);
  const span = days === 0 ? "today" : `${days} d`;
  if (card.state === "closed") return { text: `closed ${span}`, neglect: false };
  if (days > NEGLECT_DAYS) return { text: `ignored ${span}`, neglect: true };
  return { text: span, neglect: false };
}

function ColumnTitle(props: { tag: "h2" | "h3" | "h4"; spec: BoardColumnSpec; count: number }) {
  const inner = (
    <>
      <span>
        {props.spec.label} <span class="muted num">{props.count}</span>
      </span>
      {props.spec.marker ? <span class="board__auto">{props.spec.marker}</span> : null}
    </>
  );
  if (props.tag === "h2") return <h2 class="board__title">{inner}</h2>;
  if (props.tag === "h4") return <h4 class="board__title">{inner}</h4>;
  return <h3 class="board__title">{inner}</h3>;
}

function Card(props: {
  card: BoardCard;
  showRepo: boolean;
  now: number;
  canWrite: boolean;
  returnTo: string;
  selected?: { number: number; repo?: string };
}) {
  const card = props.card;
  const movable = props.canWrite && card.writable && card.state !== "closed" && card.repo !== "";
  const age = ageText(card, props.now);
  const pill = priorityPill(card.priority);
  const current =
    props.selected?.number === card.number && (props.selected.repo ?? "") === card.repo;
  return (
    <li
      class={card.mine ? "board__card board__card--mine" : "board__card"}
      data-board-card
      data-repo={card.repo}
      data-number={String(card.number)}
      aria-current={current ? "true" : undefined}
      tabindex={movable ? 0 : undefined}
      draggable={movable ? "true" : undefined}
    >
      <div class="board__card-head">
        {/* The link is the card: CSS stretches it over the whole card, so a click anywhere
        selects the record rather than only a click on the title. On a card that can move,
        `draggable="false"` hands the drag back to the card, which owns the move form; a
        card that cannot move has nothing to hand it back to. */}
        <a
          class="board__card-title"
          href={card.href}
          draggable={movable ? "false" : undefined}
          title={`#${card.number} ${card.title}`}
        >
          {card.title}
        </a>
        {movable ? (
          <span class="board__grip" title="Drag to move">
            <Icon name="grip-vertical" size={14} />
          </span>
        ) : null}
      </div>
      <div class="board__card-facts">
        {card.mine ? <span class="visually-hidden">Yours</span> : null}
        {props.showRepo ? <span class="board__repo">{card.repo}</span> : null}
        {card.labels[0] ? (
          <span class="pill pill--sm pill--plain">{card.labels[0].name}</span>
        ) : null}
        {card.priority ? <span class={`${pill} pill--sm`}>{card.priority}</span> : null}
        <span class={age.neglect ? "pill pill--sm board__neglect" : "board__age num"}>
          {age.text}
        </span>
      </div>
      {movable ? (
        <form
          method="post"
          action={`/${card.repo}/issues/${card.number}/status`}
          data-board-form
          hidden
        >
          <input type="hidden" name="return_to" value={props.returnTo} />
          <input type="hidden" name="status" value="" />
        </form>
      ) : null}
    </li>
  );
}

function Columns(props: {
  columns: BoardColumnData[];
  tag: "h2" | "h3" | "h4";
  showRepo: boolean;
  now: number;
  canWrite: boolean;
  returnTo: string;
  selected?: { number: number; repo?: string };
}) {
  return (
    <>
      {props.columns.map((column) => (
        <section
          class="board__column"
          data-board-column={column.spec.id}
          data-board-status={column.spec.closed ? undefined : (column.spec.status ?? "")}
          data-board-done={column.spec.closed ? "true" : undefined}
          aria-label={`${column.spec.label}, ${column.cards.length} ${column.cards.length === 1 ? "card" : "cards"}`}
        >
          <ColumnTitle tag={props.tag} spec={column.spec} count={column.cards.length} />
          {column.cards.length > 0 ? (
            <ul class="board__cards">
              {column.cards.map((card) => (
                <Card
                  card={card}
                  showRepo={props.showRepo}
                  now={props.now}
                  canWrite={props.canWrite}
                  returnTo={props.returnTo}
                  selected={props.selected}
                />
              ))}
            </ul>
          ) : null}
        </section>
      ))}
    </>
  );
}

export function Board(props: BoardProps) {
  // A wall on its own page hangs its columns from the page's h1; in a console the bar's h1
  // is the level above them, so they are h2 rather than starting a third level.
  const tag = props.page || props.pane ? "h2" : "h3";
  const wall = (columns: BoardColumnData[], headTag: "h2" | "h3" | "h4") => (
    <div
      class={
        props.pane ? "board board--dense board--wall board--pane" : "board board--dense board--wall"
      }
    >
      <Columns
        columns={columns}
        tag={headTag}
        showRepo={props.showRepo}
        now={props.now}
        canWrite={props.canWrite}
        returnTo={props.returnTo}
        selected={props.selected}
      />
    </div>
  );
  const single = props.groups.length === 1 && props.groups[0]?.repo === undefined;
  return (
    <>
      <p class="visually-hidden" id="board-keys">
        Focus a card and press the left or right arrow key to move it to the next column. Done holds
        closed issues only, so a card reaches it by closing the issue.
      </p>
      <p class="board__hint" role="status" data-board-hint />
      <div role="group" aria-label="Board" data-board aria-describedby="board-keys">
        {single && props.groups[0]
          ? wall(props.groups[0].columns, tag)
          : props.groups.map((group) => (
              <div class="lane">
                <h3 class="lane__head">
                  <Icon name="book" size={15} />
                  <span class="mono">{group.repo}</span>
                  <span class="muted num">{group.open ?? 0} open</span>
                </h3>
                {wall(group.columns, "h4")}
              </div>
            ))}
      </div>
      {props.canWrite ? <script dangerouslySetInnerHTML={{ __html: BOARD_SCRIPT }} /> : null}
    </>
  );
}
