import type { Hono } from "hono";

import { suggestionOf } from "../../../policy/suggestions";
import type { ReviewCommentRecord, RepoStore } from "../../../store/types";
import {
  actorFromClaims,
  apiError,
  auditRequest,
  loadRepo,
  numericId,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { announceCommit } from "../commit-events";
import { commitBody, commitOnBranch } from "../git-data/contents";
import { branchSha, findPull, pullNumber } from "./shared";

/** A suggestion is applied to source text, so a file far past this is not one. */
const MAX_FILE_BYTES = 1024 * 1024;

interface FileAt {
  objectId: string;
  text: string;
}

/**
 * One file as the branch holds it, or `undefined` when the path is gone.
 *
 * The commit is always the branch's current tip rather than `pull.headSha`: the record is
 * a projection the hook updates, and a push that the hook has not seen yet leaves it a
 * commit behind the ref a suggestion would be written onto.
 */
async function fileAt(
  deps: ApiDeps,
  key: string,
  commitId: string,
  path: string,
): Promise<FileAt | undefined> {
  const tree = await deps.enroute.listTree(key, commitId);
  const entry = tree.entries.find((item) => item.path === path);
  if (!entry || entry.kind !== "blob") return undefined;
  const object = await deps.enroute.getObject(key, entry.objectId, { maxBytes: MAX_FILE_BYTES });
  if (object.header.kind !== "blob") return undefined;
  return { objectId: entry.objectId, text: new TextDecoder().decode(object.data) };
}

/** A file's lines: a trailing newline makes a last empty element that is not a line. */
function lineCount(text: string): number {
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** The lines `start..end` as text, 1-based and inclusive; `undefined` past the end (0101). */
function linesOf(text: string, start: number, end: number): string | undefined {
  if (start < 1 || end > lineCount(text)) return undefined;
  return text
    .split("\n")
    .slice(start - 1, end)
    .join("\n");
}

/**
 * The head commit the comment saw, when the record says which one.
 *
 * A comment posted with a review carries the review, and a review records the head it was
 * written against. A comment posted on its own records nothing, so there is no marker to
 * compare and it is applied against the branch as it stands.
 */
async function reviewedHead(
  repo: RepoStore,
  comment: ReviewCommentRecord,
): Promise<string | undefined> {
  if (!comment.reviewId) return undefined;
  return (await repo.reviews.get(comment.reviewId))?.commitId;
}

/**
 * Apply a suggested change as one commit on the pull's head branch (0103).
 *
 * The proposal is the comment's own anchor — `startLine..line`, inclusive (0101) — so a
 * suggestion written on a range replaces the range and one written on a line replaces the
 * line. The commit goes through the same contents/commit path every browser edit uses, so
 * branch protection applies, the file's mode is preserved and the write is a compare-and-set
 * on the blob that was read. Nothing here touches the Git wire protocol (0007, 0020).
 */
export function registerPullSuggestionRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/pulls/:number/suggestions/:comment/apply", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    if (pull.state !== "open") {
      return unprocessable(
        c,
        `Pull request #${number} is ${pull.state}; a suggestion is applied to an open pull request.`,
      );
    }
    // A head in another repository is not a branch this repository can commit to, which is
    // the same refusal the merge gate gives (D21, 0049).
    if (pull.headRepo && pull.headRepo !== loaded.key) {
      return unprocessable(
        c,
        `The head of this pull request is in ${pull.headRepo}; a suggestion is applied to a branch in this repository.`,
      );
    }

    const wanted = Number(c.req.param("comment"));
    const comment = (await repo.reviewComments.list()).find(
      (candidate) => numericId(candidate.id) === wanted && candidate.pullNumber === number,
    );
    if (!comment) {
      return unprocessable(c, `Comment ${wanted} is not on pull request #${number}.`);
    }

    const suggestion = suggestionOf({
      body: comment.body,
      ...(comment.line !== undefined ? { line: comment.line } : {}),
      ...(comment.startLine !== undefined ? { startLine: comment.startLine } : {}),
    });
    if (!suggestion) {
      return unprocessable(
        c,
        "This comment does not propose a change: a suggestion is a ```suggestion block on a line.",
      );
    }
    // The base side of a diff is the branch the pull is merging into; its lines are not the
    // head's, and a proposal is applied to the head (0101, 0103).
    if (comment.side === "LEFT") {
      return unprocessable(
        c,
        "A suggestion on the base side names a line the head branch does not have.",
      );
    }

    const branch = pull.headRef;
    const tip = (await branchSha(deps, loaded.key, branch)) ?? pull.headSha;
    // A read that fails is "I cannot check", not "the file is gone": the two are said
    // apart so a writer is not told to look for a file that is right there.
    const current = await fileAt(deps, loaded.key, tip, comment.path).catch(() => null);
    if (current === null) {
      return unprocessable(
        c,
        `${comment.path} could not be read at ${tip.slice(0, 7)}; the suggestion was not applied.`,
      );
    }
    if (!current) {
      return unprocessable(
        c,
        `${comment.path} is not in ${branch} at ${tip.slice(0, 7)}; the suggestion has nothing to replace.`,
      );
    }

    const end = suggestion.endLine ?? 0;
    const start = suggestion.startLine ?? end;
    const anchored = linesOf(current.text, start, end);
    if (anchored === undefined) {
      return unprocessable(
        c,
        `The suggestion names lines ${start}-${end}, but ${comment.path} has ${lineCount(current.text)} lines at ${tip.slice(0, 7)}.`,
      );
    }

    // The head moving is only a problem when the anchor no longer means what it did: the
    // same lines at the commit the comment was written on must still be those lines.
    const seenAt = await reviewedHead(repo, comment);
    if (seenAt && seenAt !== tip) {
      const before = await fileAt(deps, loaded.key, seenAt, comment.path).catch(() => undefined);
      const then = before ? linesOf(before.text, start, end) : undefined;
      if (then === undefined || then !== anchored) {
        return unprocessable(
          c,
          `The head moved from ${seenAt.slice(0, 7)} to ${tip.slice(0, 7)} since this comment was written, and lines ${start}-${end} of ${comment.path} are no longer the ones it named; the anchor is ambiguous. Push a comment on the lines as they are, or edit this one.`,
        );
      }
    }

    // The file's own line ending is kept: a proposal is text, and rewriting every line of a
    // CRLF file to LF would be a change the reviewer never asked for.
    const crlf = current.text.includes("\r\n") ? "\r" : "";
    const lines = current.text.split("\n");
    const replacement = suggestion.replacement === "" ? [] : suggestion.replacement.split("\n");
    const next = [
      ...lines.slice(0, start - 1),
      ...replacement.map((line) => `${line}${crlf}`),
      ...lines.slice(end),
    ].join("\n");

    const author = comment.author.login;
    const message = `Apply suggestion from @${author}\n\n${comment.path}:${start}-${end}`;
    const write = await commitOnBranch(
      deps,
      { key: loaded.key, claims: loaded.claims },
      {
        requestedBranch: branch,
        message,
        changes: [{ path: comment.path, put: { content: new TextEncoder().encode(next) } }],
        // The blob read a moment ago must still be the one there: anything else means the
        // file moved under this apply, and guessing would replace the wrong lines.
        expectPath: comment.path,
        expectSha: current.objectId,
      },
    );
    if (!write.ok) {
      return apiError(c, write.status as never, write.message ?? "The commit was refused.");
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    announceCommit(deps, {
      repoKey: loaded.key,
      branch: write.branch!,
      before: write.tip!,
      after: write.commitId!,
      actor,
      message,
    });
    // The commit lives in Enroute, so the record follows it rather than sharing its
    // transaction (0038): a failed record fails the request, which is visible, and never
    // leaves a silent apply.
    await auditRequest(c, deps, {
      action: "review.suggestion",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: {
        comment: wanted,
        path: comment.path,
        start_line: start,
        end_line: end,
        commit_id: write.commitId ?? "",
      },
    });

    const email = actor.email ?? `${actor.login}@users.noreply.${new URL(deps.publicUrl).hostname}`;
    return sendJson(
      c,
      commitBody(deps, loaded.key, write.commitId!, message, {
        name: actor.name || actor.login,
        email,
      }),
      201,
    );
  });
}
