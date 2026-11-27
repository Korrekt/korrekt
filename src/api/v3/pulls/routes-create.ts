import type { Hono } from "hono";

import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import { pullPayload } from "../../../webhooks/payloads";
import { createPullRequestTrigger } from "../../../ci/trigger";
import { isProposalRef } from "../../../policy/proposals";
import type { PullRecord } from "../../../store/types";
import { log } from "../../../lib/logger";
import {
  accessOf,
  actorFromClaims,
  apiError,
  canWrite,
  computePullStats,
  forbidden,
  htmlUrl,
  loadRepo,
  ownerOf,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { resolvePullHead } from "./head";
import { pullJson } from "./json";
import { mayOpenProposal } from "./rules";
import { branchSha, readJson } from "./shared";

export function registerPullCreateRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/pulls", async (c) => {
    // Read on the target, then the write on the branch being proposed: for a head in the same
    // repository that is the same check as before, and for a head elsewhere it is a write on
    // that repository, never on the target (D3, D25). Opening a pull request is not a change
    // to the target — the merge is, and the merge route still demands write there.
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const headRaw = typeof body.head === "string" ? body.head : "";
    const baseRef = typeof body.base === "string" ? body.base : "";

    if (!title || !headRaw || !baseRef) {
      return unprocessable(c, "title, head and base are required.");
    }

    // An unqualified head is a branch of this repository, so the write check needs no ref read
    // and a caller who cannot write here is refused before anything is looked up — the same
    // answer, in the same order, as when this route required write to load the repository.
    // 0049 is the exception: a contributor's own `pr/<login>/…` branch is theirs to propose.
    const rawBranch = headRaw.includes(":") ? headRaw.slice(headRaw.indexOf(":") + 1) : headRaw;
    const rawHeadOwner = headRaw.includes(":")
      ? headRaw.slice(0, headRaw.indexOf(":"))
      : ownerOf(loaded.key);
    const rawIsProposal =
      rawHeadOwner === ownerOf(loaded.key) &&
      mayOpenProposal(loaded.meta, loaded.claims.login, loaded.key, rawBranch);
    if (!headRaw.includes(":") && !canWrite(await accessOf(c), loaded.key) && !rawIsProposal) {
      return forbidden(c, "You do not have write access to this repository.", "push");
    }

    const resolved = await resolvePullHead(
      deps,
      loaded.claims,
      await accessOf(c),
      loaded.key,
      headRaw,
    );
    if (!resolved.ok) return apiError(c, resolved.status, resolved.message);
    const head = resolved.head;
    const crossRepository = head.repoKey !== loaded.key;

    if (head.ref === baseRef && !crossRepository) {
      return unprocessable(c, "A pull request needs two different branches.");
    }
    if (
      !canWrite(await accessOf(c), head.repoKey) &&
      !mayOpenProposal(loaded.meta, loaded.claims.login, head.repoKey, head.ref)
    ) {
      return forbidden(
        c,
        crossRepository
          ? `You do not have write access to ${head.repoKey}, so its branches are not yours to propose.`
          : "You do not have write access to this repository.",
        "push",
      );
    }

    // 0054: a proposal branch and its pull request are 1:1. The draft normally exists
    // already; if one is open, this is the second pull request 0054 forbids rather than a
    // request to update it.
    const proposalHead = head.repoKey === loaded.key && isProposalRef(`refs/heads/${head.ref}`);
    if (proposalHead) {
      const existing = (await deps.store.repo(loaded.key).pulls.list()).find(
        (candidate) => candidate.state === "open" && candidate.headRef === head.ref,
      );
      if (existing) {
        return unprocessable(
          c,
          `A pull request already exists for this branch: ${htmlUrl(deps, `/${loaded.key}/pull/${existing.number}`)}.`,
        );
      }
    }

    const baseSha = await branchSha(deps, loaded.key, baseRef);
    if (!baseSha) {
      return unprocessable(c, "The head or base branch does not exist.");
    }
    if (!crossRepository && head.sha === baseSha) {
      return unprocessable(c, "The head branch has no commits the base branch lacks.");
    }

    // Merge bases are computed inside the target repository, so they can only be asked for
    // when the head is a branch of it. For a head elsewhere the question is not answerable
    // here at all — asking would look at a commit this repository does not store — and the
    // merge gate already refuses such a pull request for the same reason.
    if (!crossRepository) {
      const bases = await deps.enroute.findMergeBases(loaded.key, head.sha, baseSha);
      if (bases.exhausted) {
        return unprocessable(c, "The two branches share no history this repository can vouch for.");
      }
    }

    const repo = deps.store.repo(loaded.key);
    const number = await repo.allocate("pull");
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    // Measured before it is written down, so the first list that contains this pull
    // already has its real size. A cross-repository head answers undefined here and the
    // record carries no `stats` at all: null in JSON, never a zero.
    const stats = await computePullStats(deps.enroute, loaded.key, {
      number,
      headSha: head.sha,
      baseSha,
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
    });
    const pull: PullRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      // 0054: a proposal starts as a draft however it was opened — the first push usually
      // makes it, and a person who makes it by hand is working on the same branch.
      draft: body.draft === true || proposalHead,
      author: actor,
      headRef: head.ref,
      headSha: head.sha,
      // Absent for a branch of this repository.
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
      baseRef,
      baseSha,
      createdAt: now,
      updatedAt: now,
      ...(proposalHead ? { lastPushAt: now } : {}),
      ...(stats ? { stats } : {}),
    };
    await repo.pulls.put(pull, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request",
      action: "opened",
      actor,
      data: { pull_request: pullPayload(pull) },
    });

    await notify(deps, {
      logins: [loaded.meta.createdBy.login],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      reason: "review_requested",
      title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });
    await notifyMentions(deps, {
      text: pull.body,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });

    // A pipeline that declares `on: pull_request` is tested now, at the head this pull
    // request proposes, so the check a reviewer gates on exists before the first review
    // (D38). The trigger never throws — a pipeline that cannot be read leaves the pull
    // request standing — but it is awaited so the run exists by the time the server answers.
    // A later push to the branch is the `synchronize` half, and it arrives through
    // `post_receive` in `src/ci/trigger/`: a push is the only way a head branch moves.
    //
    // A head in another repository gets no run, and that is deliberate rather than an
    // omission. A run's pipeline is read from the commit it tests and its checks land in the
    // repository the run belongs to (D39); for a cross-repository head those are two
    // different repositories, and this pull request's gate reads this one. Running the other
    // repository's pipeline would execute build definitions whose result the gate never sees,
    // and running this repository's pipeline against a commit it does not store is not
    // possible at all. Neither is "the right code", so nothing runs: a cross-repository pull
    // request is reviewed on its diff, and CI for that head is its own repository's push run.
    if (crossRepository) {
      log.info("not starting a run: the head lives in another repository", {
        repo: loaded.key,
        head_repo: head.repoKey,
        pull: number,
      });
    } else {
      await createPullRequestTrigger(deps)({
        repoKey: loaded.key,
        number,
        headRef: head.ref,
        headSha: head.sha,
        baseRef,
        baseSha,
      });
    }

    return sendJson(c, await pullJson(deps, loaded.key, pull, repo, { fillStats: true }), 201);
  });
}
