import type { Hono } from "hono";

import {
  accessOf,
  auditRequest,
  canRead,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { dropFiles } from "./files";
import { issueJson, pullIssueJson } from "./json";
import { clearParentRows } from "./parents";
import { registerIssuePatchRoute } from "./routes-issue-patch";
import { findIssueByKey, findPullByNumber, numberParam } from "./shared";

/** The metadata a resolved link row draws, from the target repository's own records. */
type LinkTarget = { kind: "issue" | "pull"; title: string; state: string; draft?: boolean };

export function registerIssueDetailRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/issues/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const issue = await findIssueByKey(repo, String(number));
    if (issue) {
      return sendJson(
        c,
        await issueJson(deps, loaded.key, issue, repo, undefined, await accessOf(c)),
      );
    }

    // A pull request answered from the issue path, as GitHub does it: the two share one
    // number sequence as far as a client is concerned, and the issue view is the shape
    // `gh` and the web UI already know how to read.
    const pull = await findPullByNumber(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      await pullIssueJson(deps, loaded.key, pull, repo, undefined, await accessOf(c)),
    );
  });

  /**
   * The references recorded on a record's text (0071, 0090).
   *
   * Not a GitHub endpoint: GitHub derives links from its timeline service and exposes no
   * read for them. Korrekt records the references when the body or comment is written, so
   * this answers from one indexed read and never scans. A cross-repository target is
   * resolved only when the caller may read that repository; an inaccessible target is
   * omitted entirely, so the answer cannot disclose a record the caller cannot open.
   */
  api.get("/repos/:owner/:repo/issues/:number/links", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    // Numbers are shared by issues and pulls, so the subject is whichever holds this one.
    const record =
      (await findIssueByKey(repo, String(number))) ?? (await findPullByNumber(repo, number));
    if (!record) return c.json({ message: "Not Found" }, 404);

    const recorded = (await repo.links?.(number)) ?? [];
    const access = await accessOf(c);

    // One batch per target repository the caller may read. A repository with no metadata
    // is closed to the owning group until somebody says otherwise, the same default
    // `synthesizedMeta` applies; it is not public merely because no record says.
    const wanted = new Map<string, number[]>();
    for (const link of recorded) {
      if (link.scope === loaded.key) continue;
      const numbers = wanted.get(link.scope) ?? [];
      numbers.push(link.number);
      wanted.set(link.scope, numbers);
    }

    const resolved = new Map<string, Map<number, LinkTarget>>();
    for (const [scope, numbers] of wanted) {
      const meta = await deps.store.repositories.get(scope);
      const visible = meta
        ? canRead(access, scope, meta)
        : canRead(access, scope, { visibility: "organisation" as const, private: true });
      if (!visible) continue;
      const targets = await deps.store.repo(scope).resolveLinks?.(numbers);
      if (targets) resolved.set(scope, targets);
    }

    const links = recorded.flatMap((link) => {
      if (link.scope === loaded.key) return [link];
      const target = resolved.get(link.scope)?.get(link.number);
      return target ? [{ ...link, ...target }] : [];
    });

    return sendJson(
      c,
      links.map((link) => ({
        repository: link.scope,
        number: link.number,
        kind: link.kind ?? null,
        title: link.title ?? null,
        state: link.state ?? null,
        ...(link.draft ? { draft: true } : {}),
      })),
    );
  });

  registerIssuePatchRoute(api, deps);

  // Comments are registered before `/:number` so the comments path wins.
  /**
   * `gh issue delete` — and, because a pull request shares the number space, the same
   * route `gh pr lock` uses. A number that is a pull request is answered as one, so a
   * caller does not have to know which half of the API it is talking to.
   */
  api.delete("/repos/:owner/:repo/issues/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const issue = await findIssueByKey(repo, String(number));
    if (!issue) return c.json({ message: "Not Found" }, 404);

    // The relation rows name the issue, so they go before it does (0093): a child left
    // behind would still be counted in its parent's progress, and a child pointing at a
    // deleted parent would link to a number that no longer resolves.
    await clearParentRows(c, deps, { scope: loaded.key, number });
    await repo.issues.delete(issue.id, issue.version);
    // Comments belong to the issue; leaving them behind would make the projection grow
    // without anything able to read them. Their files go with them (0099).
    for (const comment of (await repo.comments.list()).filter(
      (entry) => entry.subjectType === "issue" && entry.subjectNumber === number,
    )) {
      await repo.comments.delete(comment.id, comment.version);
      await dropFiles(repo.objects, comment.attachments);
    }
    await dropFiles(repo.objects, issue.attachments);

    await auditRequest(c, deps, {
      action: "issue.delete",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { title: issue.title.slice(0, 80) },
    });
    return c.body(null, 204);
  });
}
