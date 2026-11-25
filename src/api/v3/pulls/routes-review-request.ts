import type { Hono } from "hono";

import type { PullRecord } from "../../../store/types";
import {
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "../helpers";
import { pullJson } from "./json";
import { findPull, pullNumber, readJson } from "./shared";

export function registerReviewRequestRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const requestedReviewers = (add: boolean) => async (c: ApiContext) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    const reviewers = Array.isArray(body?.reviewers)
      ? body.reviewers.filter((login): login is string => typeof login === "string")
      : [];
    const teams = Array.isArray(body?.team_reviewers)
      ? body.team_reviewers.filter((id): id is string => typeof id === "string")
      : [];
    for (const team of teams) {
      if (!(await deps.store.teams.has(team))) {
        return unprocessable(c, `No team ${team} exists in this installation.`);
      }
    }

    const people = new Set(pull.requestedReviewers ?? []);
    const teamIds = new Set(pull.requestedTeams ?? []);
    for (const login of reviewers) {
      if (add) people.add(login);
      else people.delete(login);
    }
    for (const team of teams) {
      if (add) teamIds.add(team);
      else teamIds.delete(team);
    }

    const updated: PullRecord = {
      ...pull,
      requestedReviewers: [...people],
      requestedTeams: [...teamIds],
      version: pull.version + 1,
      updatedAt: deps.now(),
    };
    await repo.pulls.put(updated, pull.version);
    return sendJson(c, await pullJson(deps, loaded.key, updated, repo, { fillStats: true }));
  };

  api.post("/repos/:owner/:repo/pulls/:number/requested_reviewers", requestedReviewers(true));
  api.delete("/repos/:owner/:repo/pulls/:number/requested_reviewers", requestedReviewers(false));
}
