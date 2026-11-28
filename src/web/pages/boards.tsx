import { LiveNotice, LiveScript, liveAttributes, type ConsoleLive } from "../live-region";
import { PageHeader } from "./page-layout";
import type { RepoSummary } from "./visibility";

/** One card as the board draws it (0085). */
export interface BoardCard {
  id: number;
  number: number;
  title: string;
  content_type: string;
  /** The stored order within the board; the board view reads it and ignores the column. */
  position?: number;
  /** Which repository the subject lives in: set on an organisation board, absent on a repo's. */
  repository?: string | null;
}

/** A column with its cards, in the order the API answers them. */
export interface BoardColumn {
  id: number;
  name: string;
  cards: BoardCard[];
}

export interface BoardProject {
  id: number;
  name: string;
  body: string;
  state: string;
}

/**
 * The board itself: one column per lane, cards in order, and a form that moves or removes
 * each card. Every control is a plain form post — a board that needs JavaScript to move a
 * card is a board that does not work in the browser it is read in.
 */
export function ProjectBoardPage(props: {
  repo: RepoSummary & { full_name: string };
  project: BoardProject;
  columns: BoardColumn[];
  canWrite?: boolean;
  /** The repository revision this page was drawn from, for the change feed (0098). */
  live?: ConsoleLive;
}) {
  const base = `/${props.repo.full_name}`;
  const project = props.project;
  return (
    <div {...liveAttributes(props.live)}>
      <PageHeader
        title={project.name}
        description={project.body || "A board of issues and pull requests."}
        actions={
          <div class="cluster">
            <a class="btn" href={`${base}/projects`}>
              All boards
            </a>
          </div>
        }
      />
      {props.live ? <LiveNotice /> : null}
      {project.state !== "open" ? (
        <p class="notice notice--warn" role="status">
          This board is closed. Its cards are kept; reopen it from the API to move them.
        </p>
      ) : null}
      <div class="board">
        {props.columns.map((column) => (
          <section class="board__column">
            <h2 class="board__title">
              {column.name}
              <span class="muted num">{column.cards.length}</span>
            </h2>
            <ul class="board__cards">
              {column.cards.map((card) => (
                <li class="board__card">
                  <a href={`${base}/issues?selected=${card.number}`}>
                    <span class="num mono">#{card.number}</span> {card.title}
                  </a>
                  {props.canWrite ? (
                    <form method="post" action={`${base}/projects/${project.id}/cards/${card.id}`}>
                      <input type="hidden" name="next" value={`${base}/projects/${project.id}`} />
                      <select class="select select--narrow" name="column_id" aria-label="Move to">
                        {props.columns.map((target) => (
                          <option value={target.id} selected={target.id === column.id}>
                            {target.name}
                          </option>
                        ))}
                      </select>
                      <div class="cluster">
                        <button class="btn btn--sm btn--quiet" type="submit">
                          Move
                        </button>
                        <button
                          class="btn btn--sm btn--quiet"
                          type="submit"
                          name="remove"
                          value="1"
                          formnovalidate
                        >
                          Remove
                        </button>
                      </div>
                    </form>
                  ) : null}
                </li>
              ))}
              {column.cards.length === 0 ? <li class="board__empty muted">No cards</li> : null}
            </ul>
            {props.canWrite ? (
              <form
                method="post"
                action={`${base}/projects/${project.id}/cards`}
                class="board__add"
              >
                <input type="hidden" name="column_id" value={column.id} />
                <input
                  class="input input--narrow"
                  name="number"
                  inputmode="numeric"
                  required
                  placeholder="#"
                  aria-label="Issue or pull number"
                />
                <button class="btn btn--sm" type="submit">
                  Add
                </button>
              </form>
            ) : null}
          </section>
        ))}
      </div>
      {props.live ? <LiveScript /> : null}
    </div>
  );
}
