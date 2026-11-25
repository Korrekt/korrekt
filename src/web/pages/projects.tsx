import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import type { RepoSummary } from "./visibility";

/** The list of a repository's boards, and the form that makes one. */
export function ProjectsPage(props: {
  repo: RepoSummary & { full_name: string };
  projects: Array<{ id: number; name: string; body: string; state: string }>;
  canWrite?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title="Projects"
        description="Boards of issues and pull requests, one column per stage of work."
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
      {props.canWrite ? (
        <section class="card" style="margin-top: var(--s5)">
          <div class="card__head">
            <span class="card__title">New board</span>
          </div>
          <div class="card__body">
            <form method="post" action={`${base}/projects`} class="form">
              <label class="field">
                <span class="field__label">Name</span>
                <input class="input" name="name" required placeholder="Release 2.0" />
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
                A new board starts with Todo, In progress and Done. Cards are issues or pull
                requests from this repository.
              </p>
            </form>
          </div>
        </section>
      ) : null}
    </>
  );
}
