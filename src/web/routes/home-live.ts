import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import { LIVE_KEEPALIVE_MS, LIVE_POLL_MS, LIVE_STREAM_MS, repositoryWatermark } from "../live";
import type { WebRuntime } from "../runtime/chain";
import type { RepoJson } from "../runtime/types";

/**
 * The home feed's watermark (0107).
 *
 * Home draws records from every repository the reader can see, so its revision is the *set*
 * of theirs: one `repo=count:latest` per repository, in a stable order. A change in any of
 * them moves the string and nothing else does — a read that cannot answer is not a change,
 * because that would reload the page in front of somebody who changed nothing (0096).
 */
export async function homeWatermark(rt: WebRuntime, repos: string[]): Promise<string | undefined> {
  const parts = await Promise.all(
    [...repos].sort().map(async (repo) => {
      const marker = await repositoryWatermark(rt, repo);
      return marker === undefined ? undefined : `${repo}=${marker}`;
    }),
  );
  if (parts.some((part) => part === undefined)) return undefined;
  return parts.join(";");
}

/**
 * One stream per open home tab (0107).
 *
 * Not `liveFeedRoute`: that helper splits the work into "answer access once" and "read a
 * fact per poll", and home's fact is about *many* repositories, so the list is read when the
 * connection opens and carried by this closure rather than looked up on every poll. The
 * list costs one API call per connection and not one per poll, because every call is
 * charged to the reader's budget (0069). The stream ends after an hour, like the
 * repository's, so a revoked reader is asked again.
 */
export function registerHomeLive(web: Hono, rt: WebRuntime): void {
  const intervalMs = LIVE_POLL_MS;
  const maxPolls = Math.max(1, Math.ceil(LIVE_STREAM_MS / intervalMs));
  const now = () => rt.deps.now();
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  web.get("/home/live", async (c) => {
    const login = await rt.viewer(c);
    if (!login) return c.notFound();

    const repos =
      (await rt.apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.map(
        (repo) => repo.full_name,
      ) ?? [];

    return streamSSE(c, async (stream) => {
      let stopped = false;
      let settle = () => {};
      const closed = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const stop = () => {
        if (stopped) return;
        stopped = true;
        settle();
      };
      const keepAlive = setInterval(() => {
        if (!stopped) void stream.writeSSE({ event: "ping", data: String(now()) });
      }, LIVE_KEEPALIVE_MS);
      stream.onAbort(() => {
        clearInterval(keepAlive);
        stop();
      });

      let current: string | undefined;
      let polls = 0;
      while (!stopped && polls < maxPolls) {
        polls += 1;
        const next = await homeWatermark(rt, repos).catch(() => undefined);
        if (stopped) break;
        if (next !== undefined && next !== current) {
          current = next;
          await stream.writeSSE({ data: next });
        }
        if (polls >= maxPolls) break;
        await Promise.race([sleep(intervalMs), closed]);
      }
      clearInterval(keepAlive);
      stop();
    });
  });
}
