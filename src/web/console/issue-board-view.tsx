import type { BoardColumn, BoardProject, IssueSummary } from "../pages";
import { issueHref } from "./issue-href";
import type { IssueViewProps } from "./issue-views";
import { ViewHead } from "./issue-views";
import { formatDay, priorityPill } from "./views-data";

/** The board's own records, read through the console rather than at a second board (0085). */
export interface BoardData {
  project: BoardProject;
  columns: BoardColumn[];
}

/**
 * A board card links back into this console with the card's record selected. The priority
 * and due date are a best effort from the rows the console already loaded: a card whose
 * number is not among them still draws its number and title, and no read is spent on it.
 */
function enrich(issue: IssueSummary) {
  return {
    pill: priorityPill(issue.priority),
    due: formatDay(issue.due_on),
  };
}

export function BoardView(props: IssueViewProps) {
  const allBoards = (
    <a class="btn btn--sm btn--quiet" href={`${props.base}/projects`}>
      All boards
    </a>
  );

  if (!props.boardData) {
    return (
      <section class="view" id="view-board">
        <ViewHead kind="Board · a strip of columns" title="No board yet" aside={allBoards} />
        <p class="view__note">
          This repository has no board yet. A board is a strip of columns over its issues and pulls;{" "}
          <a href={`${props.base}/projects`}>create one</a> and this view reads it.
        </p>
      </section>
    );
  }

  const { project, columns } = props.boardData;
  const loaded = new Map(props.issues.map((issue) => [issue.number, issue]));
  return (
    <section class="view" id="view-board">
      <ViewHead
        kind="Board · a strip of columns"
        title={project.name}
        aside={
          <>
            {allBoards}
            {project.body ? <span class="muted">{project.body}</span> : null}
          </>
        }
      />
      <div class="view__body">
        <div class="board">
          {columns.map((column) => (
            <section class="board__column">
              <h2 class="board__title">
                {column.name}
                <span class="muted num">{column.cards.length}</span>
              </h2>
              <ul class="board__cards">
                {column.cards.map((card) => {
                  const issue = loaded.get(card.number);
                  const extra = issue ? enrich(issue) : undefined;
                  return (
                    <li class="board__card">
                      <a
                        href={issueHref({
                          base: props.base,
                          state: props.state,
                          label: props.label,
                          assignee: props.assignee,
                          milestone: props.milestone,
                          sort: props.sort,
                          view: "board",
                          board: project.id,
                          number: card.number,
                        })}
                      >
                        <span class="num mono">#{card.number}</span> {card.title}
                      </a>
                      {extra?.pill || extra?.due ? (
                        <div class="cluster" style="margin-top: var(--s2)">
                          {extra.pill ? <span class={extra.pill}>{issue?.priority}</span> : null}
                          {extra.due ? <span class="muted">due {extra.due}</span> : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
                {column.cards.length === 0 ? <li class="board__empty muted">No cards</li> : null}
              </ul>
            </section>
          ))}
        </div>
      </div>
      <p class="view__note">
        The board's cards are its own records over these issues and pulls; the view changes where
        they are read, not where they sit.
      </p>
    </section>
  );
}
