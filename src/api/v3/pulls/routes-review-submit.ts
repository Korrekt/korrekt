import type { Hono } from "hono";

import { clientIp, clientUserAgent } from "../../../lib/audit";
import { loadRepo, sendJson, unprocessable, type ApiDeps, type ApiEnv } from "../helpers";
import { reviewJson } from "./review-json";
import { findPull, pullNumber, readJson } from "./shared";
import { submitPullReview, type ReviewCommentInput, type ReviewState } from "./submit-review";

/**
 * `POST /repos/:owner/:repo/pulls/:number/reviews`.
 *
 * The write itself — the requirement an approval answers, the waiting list it clears, the
 * audit row and the announcement — lives in `submit-review.ts`, because GraphQL submits
 * the same review and the two must not record different facts (0030, 0115). This route
 * reads REST's body and answers in REST's shape.
 */
export function registerReviewSubmitRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/pulls/:number/reviews", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body || typeof body.event !== "string") {
      return unprocessable(c, "event is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const state: ReviewState =
      body.event === "APPROVE"
        ? "approved"
        : body.event === "REQUEST_CHANGES"
          ? "changes_requested"
          : "commented";
    const requested =
      typeof body.capacity === "string"
        ? body.capacity
        : typeof body.approving_as === "string"
          ? body.approving_as
          : undefined;
    const comments: ReviewCommentInput[] = [];
    if (Array.isArray(body.comments)) {
      for (const comment of body.comments) {
        if (typeof comment !== "object" || comment === null) continue;
        const record = comment as Record<string, unknown>;
        if (typeof record.body !== "string" || typeof record.path !== "string") continue;
        comments.push({
          path: record.path,
          body: record.body,
          ...(typeof record.line === "number" ? { line: record.line } : {}),
          ...(record.side === "LEFT" || record.side === "RIGHT" ? { side: record.side } : {}),
          ...(typeof record.start_line === "number" ? { startLine: record.start_line } : {}),
          ...(record.start_side === "LEFT" || record.start_side === "RIGHT"
            ? { startSide: record.start_side }
            : {}),
        });
      }
    }

    const header = (name: string) => c.req.header(name);
    const ip = clientIp({ get: header });
    const userAgent = clientUserAgent({ get: header });
    const outcome = await submitPullReview(deps, loaded.key, pull, {
      claims: loaded.claims,
      state,
      body: typeof body.body === "string" ? body.body : "",
      ...(requested ? { requestedCapacity: requested } : {}),
      ...(comments.length > 0 ? { comments } : {}),
      ...(ip || userAgent
        ? { client: { ...(ip ? { ip } : {}), ...(userAgent ? { userAgent } : {}) } }
        : {}),
    });
    if (!outcome.ok) {
      return outcome.message === "Not Found"
        ? c.json({ message: "Not Found" }, 404)
        : unprocessable(c, outcome.message);
    }
    return sendJson(c, await reviewJson(deps, loaded.key, number, outcome.review), 201);
  });
}
