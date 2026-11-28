import type { BoardColumn, BoardProject, IssueSummary } from "../pages";
import { PaneState } from "../panes";
import { Board } from "./board";
import type { BoardGroup } from "./board-data";
import { boardCards, boardGroups } from "./board-data";
import type { IssueViewProps } from "./issue-views";

/** The board's own records, read through the console rather than at a second board (0085). */
export interface BoardData {
  project: BoardProject;
  columns: BoardColumn[];
}

/** The stored order of each card on the repository's board, by issue number (0113). */
export function boardPositions(data?: BoardData): Map<number, number> {
  const positions = new Map<number, number>();
  for (const column of data?.columns ?? []) {
    for (const card of column.cards) {
      if (card.position === undefined) continue;
      positions.set(card.number, card.position);
    }
  }
  return positions;
}

/**
 * The wall a console's records pane draws (0114).
 *
 * The page builds it, because a card's address and write permission are its repository's
 * (`/board` navigates to the issue; a console selects it) and only the page knows both. Both
 * consoles and the standalone board go through `boardCards`, so there is one wall here, not
 * a second arrangement that drifts.
 */
export interface BoardPane {
  groups: BoardGroup[];
  /** The page a write returns to: the view, the filters and the grouping it was read with. */
  returnTo: string;
  canWrite: boolean;
  /** Cards name their repository unless the lane head above them already does. */
  showRepo: boolean;
  selected?: { number: number; repo?: string };
}

/** One wall from the rows a page holds, with the columns and order 0114 decided. */
export function boardPane(options: {
  rows: IssueSummary[];
  viewer?: string | null;
  /** The repository console's key; absent on the page that spans repositories (0112). */
  repo?: string;
  href: (row: IssueSummary) => string;
  position?: (row: IssueSummary) => number | undefined;
  writable: (row: IssueSummary) => boolean;
  grouped?: boolean;
  returnTo: string;
  canWrite: boolean;
  selected?: { number: number; repo?: string };
}): BoardPane {
  // A card is an issue (0085): the REST list folds pull requests in, and a pull is
  // referenced by a card rather than being one (0114).
  const rows = options.rows.filter((row) => !row.pull_request);
  const cards = boardCards(rows, {
    viewer: options.viewer,
    ...(options.repo ? { repo: options.repo } : {}),
    href: options.href,
    ...(options.position ? { position: options.position } : {}),
    writable: options.writable,
  });
  // A repository console's own rows do not name their repository, and its cards all do;
  // the selected card is compared on both, so it takes the page's key (0112).
  const selected = options.selected
    ? { number: options.selected.number, repo: options.repo ?? options.selected.repo }
    : undefined;
  return {
    groups: boardGroups(cards, options.grouped === true),
    returnTo: options.returnTo,
    canWrite: options.canWrite,
    showRepo: options.grouped !== true,
    ...(selected ? { selected } : {}),
  };
}

/**
 * The board as one of the console's four arrangements (0097). The wall sits in the records
 * pane beside the rail and the record, so this is the wall and nothing else: the console's
 * bar already carries the switcher, and a heading, a lede and a note above the columns is
 * the stack that pushed them below the fold.
 */
export function BoardView(props: IssueViewProps) {
  if (props.recordsFailure) {
    return (
      <section class="view" id="view-board">
        <PaneState
          what="The records could not be read."
          failure={props.recordsFailure}
          retry={props.href}
        />
      </section>
    );
  }
  if (!props.board) return null;
  return (
    <section class="view" id="view-board">
      <Board
        groups={props.board.groups}
        now={Math.floor(Date.parse(`${props.today}T00:00:00Z`) / 1000)}
        returnTo={props.board.returnTo}
        canWrite={props.board.canWrite}
        showRepo={props.board.showRepo}
        pane
        {...(props.board.selected ? { selected: props.board.selected } : {})}
      />
    </section>
  );
}
