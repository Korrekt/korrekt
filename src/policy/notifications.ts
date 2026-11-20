import type { ApiDeps } from "../api/v3/helpers";
import type { NotificationReason } from "../store/types";
import { log } from "../lib/logger";
import { queueNotificationEmail } from "../mail/notify";

/**
 * Notifications: in-app always (D26), email when the person asked for it (D37).
 *
 * Neither channel may fail the action that produced it. A notification row that cannot be
 * written is logged; an email that cannot be queued is ignored. The issue comment the
 * person made is the thing that has to survive.
 */
export function notify(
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
): void {
  const seen = new Set<string>();

  for (const login of input.logins) {
    if (!login || login === input.actor || seen.has(login)) continue;
    seen.add(login);

    try {
      deps.store.notifications.put(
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
        queueNotificationEmail(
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
