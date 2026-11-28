import { Icon } from "../icons";
import type { BoardCard, BoardColumnData, BoardColumnSpec, BoardGroup } from "./board-data";
import { ageDays, NEGLECT_DAYS } from "./board-data";
import { priorityPill } from "./views-data";

/**
 * The board as the design draws it (0114): seven dense columns of one-line cards, a wall at
 * a wide window and the strip every other board is below 1100px.
 *
 * A card is moved by dragging it or, with the keyboard, by focusing it and pressing Left or
 * Right. Both submit the card's own status form — the console's write path, with the board
 * this page is (0112) as `return_to` — so the board is a reading of the issue list, not a
 * second store. `Done` takes neither: closing the issue is what puts a card there, and the
 * board says so instead of letting a drop vanish.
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
}) {
  const card = props.card;
  const movable = props.canWrite && card.writable && card.state !== "closed" && card.repo !== "";
  const age = ageText(card, props.now);
  const pill = priorityPill(card.priority);
  return (
    <li
      class={card.mine ? "board__card board__card--mine" : "board__card"}
      data-board-card
      data-repo={card.repo}
      data-number={String(card.number)}
      tabindex={movable ? 0 : undefined}
      draggable={movable ? "true" : undefined}
    >
      <div class="board__card-head">
        <a class="board__card-title" href={card.href} title={`#${card.number} ${card.title}`}>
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
  const tag = props.page ? "h2" : "h3";
  const wall = (columns: BoardColumnData[], headTag: "h2" | "h3" | "h4") => (
    <div class="board board--dense board--wall">
      <Columns
        columns={columns}
        tag={headTag}
        showRepo={props.showRepo}
        now={props.now}
        canWrite={props.canWrite}
        returnTo={props.returnTo}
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

/**
 * The only script on the board, and the only thing a board cannot do without: a drag and a
 * pair of arrow keys both end in the card's own form submit, so nothing here posts.
 */
const BOARD_SCRIPT = `(function () {
  var board = document.querySelector("[data-board]");
  if (!board) return;
  var hint = document.querySelector("[data-board-hint]");
  var dragged = null;
  function say(message) { if (hint) hint.textContent = message; }
  function columns() {
    return Array.prototype.slice.call(board.querySelectorAll("[data-board-column]"));
  }
  function calm() {
    Array.prototype.forEach.call(columns(), function (column) {
      column.classList.remove("board__column--over", "board__column--refused");
    });
  }
  function move(card, target) {
    if (!target) return false;
    if (target.hasAttribute("data-board-done")) {
      say("Done holds closed issues only. Close the issue to move it there.");
      return false;
    }
    if (target === card.closest("[data-board-column]")) return false;
    var form = card.querySelector("[data-board-form]");
    var input = form ? form.querySelector('input[name="status"]') : null;
    if (!form || !input) return false;
    input.value = target.getAttribute("data-board-status") || "";
    form.submit();
    return true;
  }
  Array.prototype.forEach.call(board.querySelectorAll("[data-board-card][draggable]"), function (card) {
    card.addEventListener("dragstart", function (event) {
      dragged = card;
      card.classList.add("board__card--dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.getAttribute("data-number") || "");
      say("Moving " + card.getAttribute("data-repo") + "#" + card.getAttribute("data-number") +
        ". Drop it on a column, or use the left and right arrow keys.");
    });
    card.addEventListener("dragend", function () {
      card.classList.remove("board__card--dragging");
      dragged = null;
      calm();
    });
    card.addEventListener("keydown", function (event) {
      // The card is the handle. The title link inside it is not: arrowing there must not
      // move a card the reader was only tabbing past.
      if (event.target !== card) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      var all = columns();
      var current = all.indexOf(card.closest("[data-board-column]"));
      if (current < 0) return;
      event.preventDefault();
      move(card, all[current + (event.key === "ArrowRight" ? 1 : -1)]);
    });
  });
  Array.prototype.forEach.call(columns(), function (column) {
    column.addEventListener("dragover", function (event) {
      if (!dragged) return;
      if (column.hasAttribute("data-board-done")) {
        column.classList.add("board__column--refused");
        say("Done holds closed issues only. Close the issue to move it there.");
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      column.classList.add("board__column--over");
    });
    column.addEventListener("dragleave", function () {
      column.classList.remove("board__column--over", "board__column--refused");
    });
    column.addEventListener("drop", function (event) {
      event.preventDefault();
      calm();
      if (dragged) move(dragged, column);
    });
  });
})();`;
