import { Icon } from "../icons";
import type { BoardCard, BoardColumnData, BoardColumnSpec } from "./board-data";
import { ageDays, NEGLECT_DAYS } from "./board-data";
import { priorityPill } from "./views-data";

/**
 * One column of the wall and the cards in it (0114).
 *
 * The head is a real button with `aria-expanded` because a column folds to a rail, and the
 * stage's hue is declared on the section itself so the cards inside it inherit it. Neither
 * is scripting's invention: the hue is the framework's, the columns arrive open, and the
 * script only remembers which ones the reader closed.
 */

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
      <button class="board__toggle" type="button" aria-expanded="true" data-board-toggle>
        <span class="board__chev">
          <Icon name="chevron-down" size={12} />
        </span>
        <span class="board__name">
          {props.spec.label} <span class="muted num">{props.count}</span>
        </span>
      </button>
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

/** The reader's fold is remembered per stage and per lane, so a rail is a choice, not a bug. */
function columnKey(lane: string, spec: BoardColumnSpec): string {
  return lane === "" ? spec.id : `${lane}/${spec.id}`;
}

export function Columns(props: {
  columns: BoardColumnData[];
  tag: "h2" | "h3" | "h4";
  showRepo: boolean;
  now: number;
  canWrite: boolean;
  returnTo: string;
  /** The lane these columns belong to: empty on the wall that spans repositories. */
  lane?: string;
  selected?: { number: number; repo?: string };
}) {
  return (
    <>
      {props.columns.map((column) => {
        const count = column.cards.length;
        const empty = count === 0;
        return (
          <section
            class="board__column"
            data-board-column={column.spec.id}
            data-board-key={columnKey(props.lane ?? "", column.spec)}
            data-board-status={column.spec.closed ? undefined : (column.spec.status ?? "")}
            data-board-done={column.spec.closed ? "true" : undefined}
            /* Which columns a reader meets folded. An empty column is a head and nothing
               else, so it starts as a rail; a column with cards never does, and only the
               reader closing it can hide them. */
            data-board-default={empty ? "closed" : "open"}
            data-board-empty={empty ? "true" : undefined}
            aria-label={`${column.spec.label}, ${count} ${count === 1 ? "card" : "cards"}`}
          >
            <ColumnTitle tag={props.tag} spec={column.spec} count={count} />
            {empty ? null : (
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
            )}
          </section>
        );
      })}
    </>
  );
}
