import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import type { BoardColumn, BoardProject } from "./boards";

/**
 * An organisation's boards (0088).
 *
 * The same two pages as a repository's, with one difference that shows on every card: an
 * organisation board spans repositories, so adding a card names both and each card prints
 * the repository it came from.
 */
export function GroupProjectsPage(props: {
  group: { login: string; name?: string };
  projects: Array<{ id: number; name: string; body: string; state: string }>;
  canAdmin: boolean;
}) {
  const base = `/groups/${props.group.login}`;
  return (
    <>
      <PageHeader
        title="Projects"
        description={`Boards of issues and pull requests across ${props.group.name || props.group.login}.`}
        actions={
          <a class="btn" href={base}>
            Overview
          </a>
        }
      />
      {props.projects.length === 0 ? (
        <Empty>No boards yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.projects.map((project) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/projects/${project.id}`}>{project.name}</a>
                    {project.state !== "open" ? <span class="pill">Closed</span> : null}
                  </div>
                  {project.body ? <div class="list__meta">{project.body}</div> : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {props.canAdmin ? (
        <section class="card" style="margin-top: var(--s5)">
          <div class="card__head">
            <span class="card__title">New board</span>
          </div>
          <div class="card__body">
            <form method="post" action={`${base}/projects`} class="form">
              <label class="field">
                <span class="field__label">Name</span>
                <input class="input" name="name" required placeholder="Quarterly plan" />
              </label>
              <label class="field">
                <span class="field__label">Description</span>
                <input class="input" name="body" placeholder="What this board tracks" />
              </label>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Create board
                </button>
              </div>
              <p class="field__hint">
                A card names a repository of this organisation and an issue or pull request in it,
                so one board can hold work from several repositories.
              </p>
            </form>
          </div>
        </section>
      ) : null}
    </>
  );
}

/** One organisation board: its columns, its cards, and where each card came from. */
export function GroupProjectBoardPage(props: {
  group: { login: string; name?: string };
  project: BoardProject;
  columns: BoardColumn[];
  canAdmin: boolean;
}) {
  const base = `/groups/${props.group.login}`;
  const project = props.project;
  return (
    <>
      <PageHeader
        title={project.name}
        description={project.body || "A board of issues and pull requests across repositories."}
        actions={
          <a class="btn" href={`${base}/projects`}>
            All boards
          </a>
        }
      />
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
                  <div class="muted small mono">{card.repository ?? ""}</div>
                  <a href={`/${card.repository ?? ""}/issues?selected=${card.number}`}>
                    <span class="num mono">#{card.number}</span> {card.title}
                  </a>
                  {props.canAdmin ? (
                    <form method="post" action={`${base}/projects/${project.id}/cards/${card.id}`}>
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
            {props.canAdmin ? (
              <form
                method="post"
                action={`${base}/projects/${project.id}/cards`}
                class="board__add"
              >
                <input type="hidden" name="column_id" value={column.id} />
                <input
                  class="input input--narrow"
                  name="repository"
                  required
                  placeholder="owner/repo"
                  aria-label="Repository"
                />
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
    </>
  );
}
