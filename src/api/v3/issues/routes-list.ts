import type { Hono } from "hono";

import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import { issuePayload } from "../../../webhooks/payloads";
import { filterInSql } from "../../../store/sql-collection";
import type { IssueRecord } from "../../../store/types";
import {
  accessOf,
  actorFromClaims,
  htmlUrl,
  loadRepo,
  newJsonCache,
  paginate,
  pagination,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { deadlineProblem, readDate, readPriority, readStatus } from "./fields";
import { issueJson, type IssueListCache } from "./json";
import { resolveParent, writeParent } from "./parents";
import { issueListQuery, selectIssues } from "./query";
import { readJson } from "./shared";
import { normaliseLabels, stringList } from "./string-list";

export function registerIssueListRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/issues", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    const issues = repo.issues;
    const query = issueListQuery(c.req.query());
    const page = pagination(c);

    const access = await accessOf(c);
    const render = async (items: IssueRecord[]) => {
      // One cache for the whole page: a hundred rows must not cost a hundred reads of the
      // same labels, milestones and comment list (see JsonCache).
      const cache = newJsonCache() as IssueListCache;
      // Counted, not listed: reading every comment to count a page's discussion was most
      // of this route's cost at an imported volume (performance.md).
      if (repo.commentCounts) {
        cache.comments = repo
          .commentCounts(
            "issue",
            items.map((issue) => issue.number),
          )
          .then((counts) => {
            const keyed = new Map<string, number>();
            for (const [number, count] of counts) keyed.set(`issue:${number}`, count);
            return keyed;
          });
      }
      return sendJson(
        c,
        await Promise.all(
          items.map((issue) => issueJson(deps, loaded.key, issue, repo, cache, access)),
        ),
      );
    };

    // The page and its total are asked of the store only when SQL means exactly what the
    // scan below means. Anything else — an unknown parameter, a label `NOCASE` cannot fold
    // — takes the scan, which is still the answer the route always gave.
    if (query.expressible && filterInSql(query.filter) && issues.listPage && issues.count) {
      const [items, total] = await Promise.all([
        issues.listPage({
          limit: page.perPage,
          offset: (page.page - 1) * page.perPage,
          filter: query.filter,
          order: query.order,
        }),
        issues.count(query.filter),
      ]);
      setLink(c, total, page);
      return render(items);
    }

    const items = selectIssues(await issues.list(), query);
    setLink(c, items.length, page);
    return render(paginate(items, page));
  });

  api.post("/repos/:owner/:repo/issues", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) return unprocessable(c, "title is required.");

    // Korrekt's own fields (0094): validated before anything is written, so a mistyped
    // date is a refusal rather than an issue created without it.
    const priority = readPriority(body.priority);
    if (!priority.ok) return unprocessable(c, priority.message);
    const status = readStatus(body.status);
    if (!status.ok) return unprocessable(c, status.message);
    const startOn = readDate("start_on", body.start_on);
    if (!startOn.ok) return unprocessable(c, startOn.message);
    const dueOn = readDate("due_on", body.due_on);
    if (!dueOn.ok) return unprocessable(c, dueOn.message);
    const deadline = deadlineProblem(startOn.value ?? undefined, dueOn.value ?? undefined);
    if (deadline) return unprocessable(c, deadline);

    const repo = deps.store.repo(loaded.key);
    const number = await repo.allocate("issue");
    const parent = await resolveParent(c, deps, { scope: loaded.key, number }, body.parent);
    if ("message" in parent) return unprocessable(c, parent.message);

    const labels = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
    const assignees = stringList(body.assignees);
    const milestone = typeof body.milestone === "number" ? body.milestone : undefined;
    const now = deps.now();
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);

    const issue: IssueRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      locked: false,
      author: actor,
      assignees,
      labels,
      ...(milestone !== undefined ? { milestone } : {}),
      ...(priority.value ? { priority: priority.value } : {}),
      ...(status.value ? { status: status.value } : {}),
      ...(startOn.value ? { startOn: startOn.value } : {}),
      ...(dueOn.value ? { dueOn: dueOn.value } : {}),
      commentCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await repo.issues.put(issue, 0);
    await writeParent(c, deps, { scope: loaded.key, number }, parent.parent, actor.login);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "issues",
      action: "opened",
      actor,
      data: { issue: issuePayload(issue) },
    });
    await notify(deps, {
      logins: assignees,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "assign",
      title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });
    // A mention in the body is a claim somebody should read it (0105).
    await notifyMentions(deps, {
      text: issue.body,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });

    return sendJson(
      c,
      await issueJson(deps, loaded.key, issue, repo, undefined, await accessOf(c)),
      201,
    );
  });
}
