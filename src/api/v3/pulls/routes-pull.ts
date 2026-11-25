import type { Hono } from "hono";

import { pullPayload } from "../../../webhooks/payloads";
import { diffText, patchText, renderChanges, sendDiff } from "../diffs";
import { deleteProposalBranch, isProposalRef } from "../../../policy/proposals";
import { normaliseLabels, stringList } from "../issues";
import {
  actorFromClaims,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { mergeability } from "./gate";
import { crossRepositoryRefusal } from "./head";
import { pullJson } from "./json";
import { branchSha, findPull, mutatePull, pullNumber, pullSuffix, readJson } from "./shared";

export function registerPullReadRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const format = pullSuffix(c);
    if (format) {
      const refused = crossRepositoryRefusal(c, loaded.key, pull);
      if (refused) return refused;
      const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
      const base = bases.baseCommitIds[0] ?? pull.baseSha;
      const diff = await deps.enroute.diffCommit(loaded.key, pull.headSha, base);
      const rendered = await renderChanges(deps, loaded.key, diff.changes);
      const body = diffText(rendered.files);
      return sendDiff(
        c,
        format === "patch"
          ? patchText(body, {
              sha: pull.headSha,
              author: {
                name: pull.author.name ?? pull.author.login,
                email: pull.author.email ?? `${pull.author.login}@localhost`,
              },
              date: pull.createdAt,
              subject: pull.title,
            })
          : body,
      );
    }

    const json = await pullJson(deps, loaded.key, pull, repo, { fillStats: true });
    const status = await mergeability(deps, loaded.key, repo, pull);
    return sendJson(c, {
      ...json,
      mergeable: status.mergeable,
      mergeable_state: status.state,
      // A list row does not pay for the reviews read, so this field is answered by the
      // single-pull and merge reads only.
      review_decision: status.reviewDecision,
    });
  });

  api.patch("/repos/:owner/:repo/pulls/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const current = await findPull(repo, number);
    if (!current) return c.json({ message: "Not Found" }, 404);
    if (current.state === "merged" && body.state === "open") {
      return unprocessable(c, "A merged pull request cannot be reopened.");
    }
    // 0056: closing a proposal deletes its branch, so there is nothing left to reopen.
    // The conversation stays; a new push of the branch name opens a fresh draft.
    if (
      current.state === "closed" &&
      body.state === "open" &&
      isProposalRef(`refs/heads/${current.headRef}`)
    ) {
      return unprocessable(
        c,
        "A closed proposal cannot be reopened; push the branch again to open a new one.",
      );
    }

    const newBase = typeof body.base === "string" ? body.base : current.baseRef;
    const baseSha =
      newBase !== current.baseRef ? await branchSha(deps, loaded.key, newBase) : current.baseSha;
    if (!baseSha) return unprocessable(c, "The base branch does not exist.");

    const now = deps.now();
    // Normalised before the compare-and-set loop: `normaliseLabels` creates a label that
    // does not exist yet, and a retry would then collide with the record it just created.
    const labels =
      body.labels !== undefined
        ? await normaliseLabels(deps, repo, loaded.key, stringList(body.labels))
        : undefined;
    const assignees = body.assignees !== undefined ? stringList(body.assignees) : undefined;

    const updated = await mutatePull(repo, number, (pull) => {
      const next = { ...pull };
      if (typeof body.title === "string") next.title = body.title;
      if (typeof body.body === "string") next.body = body.body;
      if (typeof body.draft === "boolean") next.draft = body.draft;
      // `gh pr edit --add-label` / `--add-assignee` can land here instead of on the
      // `issues/:number` routes, so both fields are mutable on this route too.
      if (labels !== undefined) next.labels = labels;
      if (assignees !== undefined) next.assignees = assignees;
      if (typeof body.base === "string") {
        next.baseRef = newBase;
        next.baseSha = baseSha;
      }
      if (body.state === "open" || body.state === "closed") {
        next.state = body.state;
        if (body.state === "closed") next.closedAt = now;
        else delete next.closedAt;
      }
      next.updatedAt = now;
      return next;
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);

    // 0056: the branch and the pull request are closed together. `deleteProposalBranch`
    // ignores every other branch, so closing an ordinary pull request changes nothing.
    if (updated.state === "closed" && current.state === "open") {
      await deleteProposalBranch(deps.enroute, loaded.key, updated);
    }

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request",
      action:
        body.state === "closed" && current.state !== "closed"
          ? "closed"
          : body.state === "open" && current.state === "closed"
            ? "reopened"
            : "edited",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
      data: { pull_request: pullPayload(updated) },
    });
    return sendJson(c, await pullJson(deps, loaded.key, updated, repo, { fillStats: true }));
  });
}
