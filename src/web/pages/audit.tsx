import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";

export interface AuditEntry {
  id: string;
  at: number;
  actor: { sub: string; login: string };
  action: string;
  scope: string;
  target: string;
  ip?: string;
  userAgent?: string;
  detail?: Record<string, string | number | boolean>;
}

/**
 * One page of the audit log (D36), shared by the instance view and the group view.
 *
 * The filters live in the query string so a view can be bookmarked and sent to someone
 * else, and the export link carries the same query — an export that ignored the filters
 * would be a different document from the one on screen.
 */
export function AuditLogPage(props: {
  title: string;
  description: string;
  entries: AuditEntry[];
  total: number;
  page: number;
  perPage: number;
  actionPath: string;
  filters: { actor?: string; action?: string; since?: string; until?: string };
  actions: string[];
  note?: string;
}) {
  const query = new URLSearchParams();
  if (props.filters.actor) query.set("actor", props.filters.actor);
  if (props.filters.action) query.set("action", props.filters.action);
  if (props.filters.since) query.set("since", props.filters.since);
  if (props.filters.until) query.set("until", props.filters.until);
  const exportQuery = new URLSearchParams(query);
  exportQuery.set("format", "csv");
  exportQuery.set("per_page", "200");

  const pageHref = (page: number) => {
    const next = new URLSearchParams(query);
    if (page > 1) next.set("page", String(page));
    const search = next.toString();
    return search ? `${props.actionPath}?${search}` : props.actionPath;
  };

  const lastPage = Math.max(1, Math.ceil(props.total / Math.max(props.perPage, 1)));

  return (
    <>
      <PageHeader
        title={props.title}
        description={props.description}
        actions={
          <a class="btn" href={`${props.actionPath}?${exportQuery.toString()}`} download>
            Export CSV
          </a>
        }
      />
      {props.note ? <p class="muted">{props.note}</p> : null}

      <section class="card">
        <div class="card__body">
          <form class="form" method="get" action={props.actionPath}>
            <div class="field-row">
              <label class="field">
                <span class="field__label">Actor</span>
                <input
                  class="input"
                  name="actor"
                  value={props.filters.actor ?? ""}
                  placeholder="anyone"
                />
              </label>
              <label class="field">
                <span class="field__label">Action</span>
                <select class="select" name="action">
                  <option value="">any action</option>
                  {props.actions.map((action) => (
                    <option value={action} selected={props.filters.action === action}>
                      {action}
                    </option>
                  ))}
                </select>
              </label>
              <label class="field">
                <span class="field__label">Since</span>
                <input class="input" name="since" type="date" value={props.filters.since ?? ""} />
              </label>
              <label class="field">
                <span class="field__label">Until</span>
                <input class="input" name="until" type="date" value={props.filters.until ?? ""} />
              </label>
            </div>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Filter
              </button>
              <a class="btn" href={props.actionPath}>
                Clear
              </a>
            </div>
          </form>
        </div>
      </section>

      {props.entries.length === 0 ? (
        <Empty>
          <p>No records match this view.</p>
          <p class="muted">
            The log is append-only: entries appear as people act, and never change afterwards.
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="muted" style="text-align:left">
                  {props.total} {props.total === 1 ? "record" : "records"}, newest first
                </caption>
                <thead>
                  <tr>
                    <th scope="col" class="col-when">
                      When
                    </th>
                    <th scope="col" class="col-actor">
                      Actor
                    </th>
                    <th scope="col">Action</th>
                    <th scope="col" class="col-scope">
                      Scope
                    </th>
                    <th scope="col" class="col-address">
                      From
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {props.entries.map((entry) => (
                    <tr>
                      <td class="col-when">
                        <time datetime={new Date(entry.at * 1000).toISOString()}>
                          {new Date(entry.at * 1000).toISOString().replace("T", " ").slice(0, 16)}
                        </time>
                      </td>
                      <td class="col-actor">
                        {entry.actor.login ? (
                          <a href={`/users/${entry.actor.login}`}>{entry.actor.login}</a>
                        ) : (
                          <span class="muted">system</span>
                        )}
                      </td>
                      <td>
                        <code>{entry.action}</code>
                        {entry.target ? <div class="audit-target muted">{entry.target}</div> : null}
                        {entry.detail ? (
                          <div class="audit-detail muted">
                            {Object.entries(entry.detail)
                              .slice(0, 4)
                              .map(([key, value]) => `${key}=${String(value)}`)
                              .join(" · ")}
                          </div>
                        ) : null}
                      </td>
                      <td class="col-scope">
                        {entry.scope ? <code>{entry.scope}</code> : <span class="muted">—</span>}
                      </td>
                      <td class="col-address">
                        {entry.ip ? <code>{entry.ip}</code> : <span class="muted">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {lastPage > 1 ? (
        <nav class="pagination" aria-label="Audit log pages">
          {props.page > 1 ? (
            <a class="btn" href={pageHref(props.page - 1)} rel="prev">
              Newer
            </a>
          ) : null}
          <span class="muted">
            Page {props.page} of {lastPage}
          </span>
          {props.page < lastPage ? (
            <a class="btn" href={pageHref(props.page + 1)} rel="next">
              Older
            </a>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

export const NOTIFICATION_REASONS: Array<{ key: string; label: string; detail: string }> = [
  {
    key: "assign",
    label: "Assigned to me",
    detail: "Someone puts an issue or pull request on you.",
  },
  {
    key: "review_requested",
    label: "Review requested",
    detail: "You are asked to review a pull request.",
  },
  { key: "mention", label: "Mentions", detail: "Your handle appears in a comment." },
  { key: "comment", label: "Comments", detail: "Someone comments after you." },
  {
    key: "state_change",
    label: "Closed or reopened",
    detail: "Something you follow changes state.",
  },
  { key: "merge", label: "Merged", detail: "A pull request you opened is merged." },
];
