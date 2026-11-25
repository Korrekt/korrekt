import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { RelativeTime } from "./time";

export interface NotificationThread {
  id: number;
  unread: boolean;
  reason: string;
  updated_at: string;
  repository: { full_name: string };
  subject: { title: string; type: string; url: string; number?: number };
}

/**
 * The page a thread is about. `subject.url` is the API's address for the record — a
 * client asking for it gets JSON — so the inbox links to the console instead: the issue,
 * the pull's console, the releases page, or the repository itself.
 */
export function notificationHref(thread: NotificationThread): string {
  const base = `/${thread.repository.full_name}`;
  const number = thread.subject.number;
  if (thread.subject.type === "PullRequest" && number !== undefined) {
    return `${base}/pull/${number}`;
  }
  if (thread.subject.type === "Issue" && number !== undefined) {
    return `${base}/issues/${number}`;
  }
  if (thread.subject.type === "Release") return `${base}/releases`;
  return base;
}

export function NotificationsPage(props: { threads: NotificationThread[] }) {
  return (
    <>
      <PageHeader
        title="Notifications"
        description="Assignments, reviews, mentions and merges that involve you."
        actions={
          <form method="post" action="/notifications/read-all">
            <button class="btn" type="submit">
              Mark all as read
            </button>
          </form>
        }
      />
      {props.threads.length === 0 ? (
        <section class="card">
          <div class="card__body">
            <Empty>No notifications.</Empty>
          </div>
        </section>
      ) : (
        <section class="card">
          <ul class="list">
            {props.threads.map((thread) => (
              <li class="list__row">
                {/* Read/unread has its own mark: the open and shut glyphs say what a record
                    is, and a notification about a closed issue would have worn the green
                    "open" ring. */}
                <span
                  class={thread.unread ? "notify-mark" : "notify-mark notify-mark--read"}
                  role="img"
                  aria-label={thread.unread ? "Unread" : "Read"}
                />
                <div class="list__main">
                  <div class="list__title">
                    <a href={notificationHref(thread)}>{thread.subject.title}</a>
                  </div>
                  <div class="list__meta">
                    {thread.repository.full_name} · {thread.reason} ·{" "}
                    <RelativeTime value={thread.updated_at} />
                  </div>
                </div>
                {thread.unread ? (
                  <form method="post" action={`/notifications/${thread.id}/read`}>
                    <button class="btn btn--sm" type="submit">
                      Mark read
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
