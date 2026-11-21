import type { ApiDeps } from "../api/v3/helpers";
import type { Collection, NotificationReason, NotificationRecord } from "../store/types";
import { log } from "../lib/logger";
import { queueNotificationEmail } from "../mail/notify";

/**
 * Notifications: in-app always (D26), email when the person asked for it (D37).
 *
 * Neither channel may fail the action that produced it. A notification row that cannot be
 * written is logged; an email that cannot be queued is ignored. The issue comment the
 * person made is the thing that has to survive.
 */
export async function notify(
  deps: ApiDeps,
  input: {
    logins: Array<string | undefined>;
    actor: string;
    repo: string;
    subjectType: "issue" | "pull" | "release" | "repository";
    subjectNumber?: number;
    reason: NotificationReason;
    title: string;
    url: string;
  },
): Promise<void> {
  const seen = new Set<string>();

  for (const login of input.logins) {
    if (!login || login === input.actor || seen.has(login)) continue;
    seen.add(login);

    try {
      await deps.store.notifications.put(
        {
          id: crypto.randomUUID(),
          login,
          repo: input.repo,
          subjectType: input.subjectType,
          ...(input.subjectNumber !== undefined
            ? { subjectNumber: input.subjectNumber }
            : {}),
          reason: input.reason,
          title: input.title,
          url: input.url,
          unread: true,
          updatedAt: deps.now(),
          version: 1,
        },
        0,
      );
    } catch (error) {
      // A notification is advisory; failing to record one must not fail the
      // issue or comment the person already made.
      log.warn("notification write failed", { error });
    }

    if (deps.mailFrom) {
      try {
        await queueNotificationEmail(
          deps.store,
          {
            login,
            actor: input.actor,
            repo: input.repo,
            subjectType: input.subjectType,
            ...(input.subjectNumber !== undefined
              ? { subjectNumber: input.subjectNumber }
              : {}),
            reason: input.reason,
            title: input.title,
            url: input.url,
          },
          deps.publicUrl,
          deps.mailFrom,
          deps.now(),
        );
      } catch (error) {
        log.warn("could not queue notification email", { error });
      }
    }
  }
}

/**
 * Drops read notification threads past the retention window.
 *
 * Unread is the inbox; a read thread is state nobody consults again, so it is the part
 * that grows forever. The window is a policy choice (`KORREKT_NOTIFICATION_RETENTION_DAYS`,
 * 90 days by default), and `0` keeps everything. Deleting appends to the log like any
 * other mutation (D7) — a pruned thread is gone, never rewritten to look old.
 */
export async function pruneReadNotifications(
  notifications: Collection<NotificationRecord>,
  now: number,
  days: number,
): Promise<number> {
  if (days <= 0) return 0;
  const cutoff = now - days * 24 * 3600;
  let pruned = 0;

  for (const notification of await notifications.list()) {
    if (notification.unread || notification.updatedAt >= cutoff) continue;
    if (!(await notifications.has(notification.id))) continue;
    await notifications.delete(notification.id, notification.version);
    pruned++;
  }

  return pruned;
}
