/** An issue this one waits on, or one that waits on it (0082). */
export interface DependencyRow {
  number: number;
  title: string;
  state: string;
}

/**
 * The dependency facts, drawn as one row each — what this record waits for and what waits
 * for it. The add and remove controls sit beside the list they change, and both directions
 * read the same rows, so removing here changes the other record's page too.
 */
export function DependencyFacts(props: {
  base: string;
  number: number;
  blockedBy: DependencyRow[];
  blocking: DependencyRow[];
  next: string;
  canWrite?: boolean;
}) {
  const row = (issue: DependencyRow, action?: string) => (
    <div class="cluster" style="gap: var(--s2); min-width: 0">
      <a class="mono" href={`${props.base}/issues?selected=${issue.number}`}>
        #{issue.number}
      </a>
      <span class="muted">{issue.title}</span>
      {issue.state !== "open" ? <span class="pill">closed</span> : null}
      {action ? (
        <form method="post" action={action} style="margin-left: auto">
          <input type="hidden" name="next" value={props.next} />
          <button class="btn btn--sm btn--quiet" type="submit">
            Remove
          </button>
        </form>
      ) : null}
    </div>
  );

  return (
    <>
      <div class="con__fact">
        <dt>Blocked by</dt>
        <dd class="stack stack--tight">
          {props.blockedBy.length === 0 ? (
            <span class="muted">nothing</span>
          ) : (
            props.blockedBy.map((issue) =>
              row(
                issue,
                props.canWrite
                  ? `${props.base}/issues/${props.number}/dependencies/${issue.number}/remove`
                  : undefined,
              ),
            )
          )}
          {props.canWrite ? (
            <form
              method="post"
              action={`${props.base}/issues/${props.number}/dependencies`}
              class="cluster"
            >
              <input type="hidden" name="next" value={props.next} />
              <input
                class="input input--narrow"
                name="number"
                inputmode="numeric"
                required
                placeholder="#"
                aria-label="Issue number this one waits for"
              />
              <button class="btn btn--sm" type="submit">
                Add
              </button>
            </form>
          ) : null}
        </dd>
      </div>
      {props.blocking.length > 0 ? (
        <div class="con__fact">
          <dt>Blocking</dt>
          <dd class="stack stack--tight">{props.blocking.map((issue) => row(issue))}</dd>
        </div>
      ) : null}
    </>
  );
}
