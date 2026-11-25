/**
 * The draft a first push creates (0050, 0054): the head commit's own words as title and
 * body, measured so the list that shows it never has to say "not measured".
 */

import { computePullStats } from "../../api/v3/helpers";
import { log } from "../../lib/logger";
import type { Actor, PullRecord } from "../../store/types";
import { BRANCH_PREFIX } from "./shared";
import type { ProposalPolicyOptions } from "./types";

async function describe(
  options: ProposalPolicyOptions,
  repoKey: string,
  sha: string,
  branch: string,
): Promise<{ title: string; body: string }> {
  const { enroute } = options;
  const fallback = { title: branch.split("/").slice(2).join("/") || branch, body: "" };
  try {
    const { commits } = await enroute.listCommits(repoKey, sha, { limit: 1 });
    const head = commits[0];
    if (!head) return fallback;
    return { title: head.summary || fallback.title, body: head.body };
  } catch (error) {
    log.warn("could not read the commit a proposal branch points at", {
      repo: repoKey,
      sha,
      error: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
}

/** The draft a first push opens: one draft per branch, never a reviewer (0054). */
export async function openDraft(
  options: ProposalPolicyOptions,
  input: { repoKey: string; branch: string; sha: string; author: Actor; now: number },
): Promise<PullRecord | undefined> {
  const { store, enroute } = options;
  const repo = store.repo(input.repoKey);
  const meta = await store.repositories.get(input.repoKey);
  const baseRef = (meta?.defaultBranch ?? "main").replace(/^refs\/heads\//, "");

  let baseSha = "";
  try {
    const { refs } = await enroute.listRefs(input.repoKey, [`${BRANCH_PREFIX}${baseRef}`]);
    baseSha = refs.find((ref) => ref.name === `${BRANCH_PREFIX}${baseRef}`)?.objectId ?? "";
  } catch (error) {
    log.warn("could not read the default branch for a proposal", {
      repo: input.repoKey,
      branch: input.branch,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!baseSha) {
    // A pull request needs both ends. Without one the branch still exists and a
    // maintainer can open the pull request by hand, so this is a missing draft rather
    // than a failed push.
    log.warn("not opening a proposal: the target branch has no tip", {
      repo: input.repoKey,
      branch: input.branch,
      base: baseRef,
    });
    return undefined;
  }

  const { title, body } = await describe(options, input.repoKey, input.sha, input.branch);
  const number = await repo.allocate("pull");
  const stats = await computePullStats(enroute, input.repoKey, {
    number,
    headSha: input.sha,
    baseSha,
  });
  const pull: PullRecord = {
    id: String(number),
    version: 1,
    number,
    title,
    body,
    state: "open",
    // 0054: a first push is work in progress, so it requests no reviewers.
    draft: true,
    author: input.author,
    headRef: input.branch,
    headSha: input.sha,
    baseRef,
    baseSha,
    createdAt: input.now,
    updatedAt: input.now,
    lastPushAt: input.now,
    // Undefined means "could not measure": the record is written without stats rather
    // than with zeros, and a later single-pull read fills it.
    ...(stats ? { stats } : {}),
  };
  await repo.pulls.put(pull, 0);
  return pull;
}
