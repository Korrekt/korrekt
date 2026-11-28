import { mintToken } from "../../src/enroute/hooks/token";
import type { NotificationRecord } from "../../src/store/types";
import type { WebhookDispatcher } from "../../src/webhooks/deliver/types";
import { COMMIT, NOW, fixture, json } from "./fixtures";

/**
 * The plumbing for comparing the two API tiers (0115).
 *
 * Each test performs one operation over REST and over GraphQL, in separate fixtures with a
 * recording webhook dispatcher, and compares what the rest of the instance was told.
 */

export type Request = Awaited<ReturnType<typeof fixture>>["request"];
export type App = Awaited<ReturnType<typeof fixture>>["app"];
export type Store = Awaited<ReturnType<typeof fixture>>["store"];

export interface Captured {
  event: string;
  action: string;
}

export const b64 = (raw: string): string => new TextEncoder().encode(raw).toBase64();

export const repoNodeId = b64("Repositoryacme/widgets");
export const pullNodeId = b64("PullRequestacme/widgets#1");

export function recordingWebhooks(): { events: Captured[]; dispatcher: WebhookDispatcher } {
  const events: Captured[] = [];
  const dispatcher = {
    emit: (input: Captured) => {
      events.push({ event: input.event, action: input.action });
    },
  } as unknown as WebhookDispatcher;
  return { events, dispatcher };
}

export async function gql(
  request: Request,
  query: string,
  variables: Record<string, unknown>,
): Promise<Record<string, any>> {
  const response = await request("/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  return (await json(response)) as Record<string, any>;
}

export const send = (request: Request, path: string, body: unknown, method = "POST") =>
  request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export async function announcements(
  store: Store,
): Promise<{ notifications: string[]; audits: string[] }> {
  const rows = (await store.notifications.list()) as NotificationRecord[];
  return {
    notifications: rows.map((row) => `${row.reason}:${row.login}`).sort(),
    audits: (await store.audit.list()).map((row) => row.action).sort(),
  };
}

export async function seedPull(store: Store, extra: Record<string, unknown> = {}): Promise<void> {
  await store.repo("acme/widgets").pulls.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Change",
      body: "",
      state: "open",
      draft: false,
      author: { sub: "user-alice", login: "alice" },
      headRef: "feature",
      headSha: COMMIT,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
      requestedReviewers: ["octocat"],
      requestedTeams: [],
      ...extra,
    } as never,
    0,
  );
}

/** A second person with write access, for a reply whose author is not the thread's. */
export function asWriter(app: App, login: string): Request {
  const token = mintToken(
    {
      sub: `user-${login}`,
      login,
      name: login,
      email: `${login}@example.com`,
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: `j-${login}`,
    },
    "test-secret",
  );
  return (path, init = {}) =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });
}
