import type { BoardColumn, BoardProject, IssueSummary } from "../pages";
import { PaneState } from "../panes";
import { Board } from "./board";
import { boardCard, boardGroup } from "./board-data";
import { issueHref } from "./issue-href";
import type { IssueViewProps } from "./issue-views";
import { ViewHead } from "./issue-views";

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
 * The repository console's board (0114): the same seven columns as `/board`, narrowed to
 * this repository because the console already is. It is a reading of the issues the page
 * holds, so a closed issue needs no second read to reach `Done`; the board's own records
 * only supply the stored order within a column.
 *
 * A card opens the issue in the list console, not this view: the board has no record pane
 * beside it — that is what makes it a wall — so a link back into `?view=board&selected=`
 * would hide the record it had just selected.
 */
export function BoardView(
  props: IssueViewProps & {
    boardIssues?: IssueSummary[];
    positions?: Map<number, number>;
    canWrite?: boolean;
    viewer?: string | null;
  },
) {
  if (props.recordsFailure) {
    return (
      <section class="view" id="view-board">
        <ViewHead kind="Board · a column is a decision" title="Board" />
        <PaneState
          what="The records could not be read."
          failure={props.recordsFailure}
          retry={props.href}
        />
      </section>
    );
  }

  // A card is an issue (0085): the REST list folds pull requests in, and a pull is
  // referenced by a card rather than being one (0114).
  const rows = (props.boardIssues ?? props.issues).filter((row) => !row.pull_request);
  const repo = props.base?.replace(/^\//, "") ?? "";
  const cards = rows.map((row) => {
    const position = props.positions?.get(row.number);
    return boardCard(row, {
      repo,
      viewer: props.viewer,
      href: issueHref({
        base: props.base,
        list: props.list,
        state: props.state,
        label: props.label,
        assignee: props.assignee,
        milestone: props.milestone,
        sort: props.sort,
        number: row.number,
      }),
      ...(position === undefined ? {} : { position }),
      writable: props.canWrite === true,
    });
  });

  return (
    <section class="view" id="view-board">
      <ViewHead
        kind="Board · a column is a decision"
        title={`${props.counts.open} open · ${props.counts.closed} closed`}
        aside={<span class="muted">Stored order, then the longest wait first</span>}
      />
      <div class="view__body view__body--board">
        <Board
          groups={[boardGroup(cards)]}
          now={Math.floor(Date.parse(`${props.today}T00:00:00Z`) / 1000)}
          returnTo={props.href}
          canWrite={props.canWrite === true}
          showRepo={false}
        />
      </div>
    </section>
  );
}
