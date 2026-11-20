import type { Hono } from "hono";

import type { NotificationRecord } from "../../store/types";
import { log } from "../../lib/logger";
import {
  apiUrl,
  htmlUrl,
  iso,
  loadRepo,
  nodeId,
  numericId,
  paginate,
  pagination,
  sendJson,
  setLink,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

/**
 * A thread's repository visibility. The record is the only source; a notification can
 * outlive its repository's deletion, and an unknown repository is not evidence of privacy —
 * claiming `private: true` is what makes clients hide a thread the caller already holds.
 */
function repositoryPrivate(deps: ApiDeps, key: string): boolean {
  return deps.store.repositories.get(key)?.private ?? false;
}

function threadJson(
  deps: ApiDeps,
  notification: NotificationRecord,
): Record<string, unknown> {
  const [owner, name] = notification.repo.split("/");
  const subjectType =
    notification.subjectType === "pull"
      ? "PullRequest"
      : notification.subjectType === "issue"
        ? "Issue"
        : notification.subjectType === "release"
          ? "Release"
          : "Repository";
  const subjectUrl =
    notification.subjectType === "pull"
      ? apiUrl(deps, `/repos/${notification.repo}/pulls/${notification.subjectNumber}`)
      : notification.subjectType === "issue"
        ? apiUrl(deps, `/repos/${notification.repo}/issues/${notification.subjectNumber}`)
        : apiUrl(deps, `/repos/${notification.repo}`);

  return {
    id: numericId(notification.id),
    node_id: nodeId("NotificationThread", notification.id),
    repository: {
      id: numericId(`repo:${notification.repo}`),
      node_id: nodeId("Repository", notification.repo),
      name: name ?? notification.repo,
      full_name: notification.repo,
      owner: userJson(deps, owner ?? notification.repo),
      private: repositoryPrivate(deps, notification.repo),
      html_url: htmlUrl(deps, `/${notification.repo}`),
      url: apiUrl(deps, `/repos/${notification.repo}`),
    },
    subject: {
      title: notification.title,
      url: subjectUrl,
      latest_comment_url: subjectUrl,
      type: subjectType,
    },
    reason: notification.reason,
    unread: notification.unread,
    updated_at: iso(notification.updatedAt),
    last_read_at: notification.unread ? null : iso(notification.updatedAt),
    url: apiUrl(deps, `/notifications/threads/${numericId(notification.id)}`),
    subscription_url: apiUrl(
      deps,
      `/repos/${notification.repo}/subscription`,
    ),
  };
}

function markRead(
  deps: ApiDeps,
  notification: NotificationRecord,
): NotificationRecord {
  if (!notification.unread) return notification;
  return deps.store.notifications.put(
    {
      ...notification,
      unread: false,
      updatedAt: deps.now(),
      version: notification.version + 1,
    },
    notification.version,
  );
}

export function registerNotificationRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/notifications", (c) => {
    const claims = c.get("claims");
    const items = deps.store.notifications
      .list()
      .filter((notification) => notification.login === claims.login)
      .sort((left, right) => right.updatedAt - left.updatedAt);
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page).map((notification) => threadJson(deps, notification)));
  });

  api.get("/repos/:owner/:repo/notifications", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const claims = c.get("claims");
    const items = deps.store.notifications
      .list()
      .filter(
        (notification) =>
          notification.login === claims.login && notification.repo === loaded.key,
      )
      .sort((left, right) => right.updatedAt - left.updatedAt);
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page).map((notification) => threadJson(deps, notification)));
  });

  api.get("/notifications/threads/:id", (c) => {
    const claims = c.get("claims");
    const id = Number(c.req.param("id"));
    const notification = deps.store.notifications
      .list()
      .find(
        (candidate) =>
          numericId(candidate.id) === id && candidate.login === claims.login,
      );
    if (!notification) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, threadJson(deps, notification));
  });

  const patchThread = (c: ApiContext) => {
    const claims = c.get("claims");
    const id = Number(c.req.param("id"));
    const notification = deps.store.notifications
      .list()
      .find(
        (candidate) =>
          numericId(candidate.id) === id && candidate.login === claims.login,
      );
    if (!notification) return c.json({ message: "Not Found" }, 404);
    const updated = markRead(deps, notification);
    return sendJson(c, threadJson(deps, updated));
  };

  api.patch("/notifications/threads/:id", patchThread);
  api.post("/notifications/threads/:id", patchThread);

  api.delete("/notifications/threads/:id", (c) => {
    const claims = c.get("claims");
    const id = Number(c.req.param("id"));
    const notification = deps.store.notifications
      .list()
      .find(
        (candidate) =>
          numericId(candidate.id) === id && candidate.login === claims.login,
      );
    if (notification) markRead(deps, notification);
    return c.body(null, 205);
  });

  api.put("/notifications", (c) => {
    const claims = c.get("claims");
    for (const notification of deps.store.notifications.list()) {
      if (notification.login === claims.login && notification.unread) {
        try {
          markRead(deps, notification);
        } catch (error) {
          log.warn("notification update failed", { error });
        }
      }
    }
    return c.json({ message: "Notifications marked as read." });
  });
}
