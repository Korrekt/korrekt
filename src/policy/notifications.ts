import type { ApiDeps } from "../api/v3/helpers";
import type { NotificationReason } from "../store/types";
import { log } from "../lib/logger";

/**
 * In-app notifications (D26). `post_receive` and the review routes are the
 * producers; nothing here sends email or depends on a delivery guarantee.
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
  }
}
