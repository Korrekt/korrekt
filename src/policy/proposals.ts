/**
 * Proposal branches: what replaced forks (0049–0057).
 *
 * A proposal is one branch under `refs/heads/pr/<owner>/<name>` and exactly one pull
 * request (0050, 0054). Who may push into that namespace is decided before anything
 * lands, in `src/enroute/hooks/authorize.ts`; this module owns what a proposal *is*: the
 * draft a first push creates, the head a later push records, the closing a deleted branch
 * causes, and the quota and idle sweep (0053, 0056).
 *
 * Everything here runs on `post_receive`, which Enroute delivers best effort and at most
 * once. Nothing can be refused there, so a failure is logged and the push stands — the
 * same contract as `src/ci/trigger.ts`, and the opposite of the hook's own fail-closed
 * rule, because there is nothing left to fail.
 */

import { computePullStats } from "../api/v3/helpers";
import type { EnrouteClient } from "../enroute/api/client";
import type { RefCommand } from "../enroute/hooks/codec";
import type { Actor, PullRecord, Store } from "../store/types";
import { log } from "../lib/logger";

/** The namespace 0050 settles on, as a full refname prefix. */
export const PROPOSAL_PREFIX = "refs/heads/pr/";

/** Open proposals one account may hold per repository (0053). */
export const PROPOSAL_QUOTA = 10;

/** Idle seconds after which an unreferenced proposal branch is deleted (0053). */
export const PROPOSAL_IDLE_SECONDS = 90 * 24 * 60 * 60;

const BRANCH_PREFIX = "refs/heads/";

/**
 * The account a proposal branch belongs to, from its name alone.
 *
 * 0050 makes the owner segment part of the branch name at creation and says it never
 * changes, so the name is the authority: a handle edited afterwards does not hand the
 * branch to whoever now holds the old login, and does not lock the branch out of the
 * namespace it was created in.
 */
export function proposalOwner(refname: string): string | undefined {
  if (!refname.startsWith(PROPOSAL_PREFIX)) return undefined;
  const [owner, ...rest] = refname.slice(PROPOSAL_PREFIX.length).split("/");
  if (!owner || rest.join("/") === "") return undefined;
  return owner;
}

export function isProposalRef(refname: string): boolean {
  return proposalOwner(refname) !== undefined;
}

/** `refs/heads/pr/dana/fix/x` → `pr/dana/fix/x`: the form a pull request stores. */
export function proposalBranch(refname: string): string {
  return refname.slice(BRANCH_PREFIX.length);
}

/** `pr/dana/fix/x` → `refs/heads/pr/dana/fix/x`. */
export function proposalRef(branch: string): string {
  return `${BRANCH_PREFIX}${branch}`;
}

/**
 * Whether readers may open proposals here (0051, 0052).
 *
 * On for a repository with no record and for a record written before the switch existed.
 * A private repository's read set is the people it was granted to, so "on" is not an
 * invitation to strangers there.
 */
export function acceptsContributions(
  meta: { acceptOutsideContributions?: boolean } | undefined,
): boolean {
  return meta?.acceptOutsideContributions !== false;
}

/**
 * Every pull request whose head is a proposal branch of this repository.
 *
 * A head in another repository is excluded: its branch belongs to that repository's
 * proposal namespace, and counting it here would spend this one's quota on somebody
 * else's branch.
 */
export function proposalPulls(pulls: PullRecord[]): PullRecord[] {
  return pulls.filter(
    (pull) => pull.headRepo === undefined && isProposalRef(proposalRef(pull.headRef)),
  );
}

/** The open proposals one account holds, which is what the quota counts (0053). */
export function openProposalCount(pulls: PullRecord[], owner: string): number {
  return proposalPulls(pulls).filter(
    (pull) => pull.state === "open" && proposalOwner(proposalRef(pull.headRef)) === owner,
  ).length;
}

export interface ProposalSummary {
  number: number;
  owner: string;
  branch: string;
  draft: boolean;
  state: PullRecord["state"];
  headSha: string;
  createdAt: number;
  lastPushAt?: number;
}

/**
 * The open proposals of a repository, oldest first, with the owner lifted out of the
 * branch name so a UI does not have to parse it and the API keeps its `gh` shapes.
 */
export function listProposals(pulls: PullRecord[]): ProposalSummary[] {
  return proposalPulls(pulls)
    .filter((pull) => pull.state === "open")
    .sort((left, right) => left.number - right.number)
    .map((pull) => ({
      number: pull.number,
      owner: proposalOwner(proposalRef(pull.headRef)) ?? pull.author.login,
      branch: pull.headRef,
      draft: pull.draft,
      state: pull.state,
      headSha: pull.headSha,
      createdAt: pull.createdAt,
      ...(pull.lastPushAt !== undefined ? { lastPushAt: pull.lastPushAt } : {}),
    }));
}

/** What a landed push leaves behind for the proposal path. */
export interface ProposalPush {
  repoKey: string;
  /**
   * Who pushed. `login` is present only when `authorize` issued a contributor grant, which
   * is the only case where the hook knows the handle; a maintainer's push carries the
   * subject alone, and the branch name names the owner.
   */
  actor: { sub: string; login?: string };
  commands: RefCommand[];
  now: number;
}

export interface ProposalPolicy {
  /** Open proposals an account holds here, for the quota decision on `pre_receive`. */
  openCount(repoKey: string, login: string): Promise<number>;
  /** Record what landed. Returns the `post_receive` lines for whoever pushed. */
  afterPush(push: ProposalPush): Promise<string[]>;
}

export interface ProposalPolicyOptions {
  store: Store;
  /**
   * Only the calls a proposal needs, so a test does not fake a whole client. The diff
   * calls measure the new head: a draft written here must carry its size, or the list
   * that shows it would have to say "not measured" for work it just saw.
   */
  enroute: Pick<
    EnrouteClient,
    "listRefs" | "updateRefs" | "listCommits" | "findMergeBases" | "diffCommit" | "getObject"
  >;
  publicUrl: string;
}

/**
 * Delete a proposal branch with an ordinary ref update (0056).
 *
 * Not a `UpdateRefs` that skips policy by accident: it is housekeeping after a decision
 * that ran through policy (the close or merge), and `pre_receive` never runs for a merge
 * anyway — which is exactly why merges are commits Korrekt pushes and this is not.
 */
export async function deleteProposalBranch(
  enroute: Pick<EnrouteClient, "listRefs" | "updateRefs">,
  repoKey: string,
  pull: PullRecord,
): Promise<boolean> {
  const refname = proposalRef(pull.headRef);
  if (!isProposalRef(refname)) return false;

  try {
    // The tip, not `pull.headSha`: a push that arrived after the last recorded head
    // leaves the record behind the branch, and a delete named by a stale id is refused.
    const { refs } = await enroute.listRefs(repoKey, [refname]);
    const tip = refs.find((ref) => ref.name === refname)?.objectId ?? pull.headSha;
    await enroute.updateRefs(repoKey, [{ refname, oldObjectId: tip }]);
    return true;
  } catch (error) {
    // The pull request is already closed as far as every reader is concerned; a branch
    // that outlives it is the sweep's problem, and failing the request over it would make
    // `gh pr close` look broken for a reason it cannot fix.
    log.warn("could not delete a proposal branch", {
      repo: repoKey,
      branch: pull.headRef,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export function createProposalPolicy(options: ProposalPolicyOptions): ProposalPolicy {
  const { store, enroute, publicUrl } = options;

  async function openCount(repoKey: string, login: string): Promise<number> {
    return openProposalCount(await store.repo(repoKey).pulls.list(), login);
  }

  /**
   * Title and body for the draft: the head commit's own words, which is what a person
   * would have typed. The branch name is the fallback when the object is unreadable,
   * because a pull request titled after its branch is better than none.
   */
  async function describe(
    repoKey: string,
    sha: string,
    branch: string,
  ): Promise<{ title: string; body: string }> {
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

  async function openDraft(input: {
    repoKey: string;
    branch: string;
    sha: string;
    author: Actor;
    now: number;
  }): Promise<PullRecord | undefined> {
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

    const { title, body } = await describe(input.repoKey, input.sha, input.branch);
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

  /**
   * Move the recorded head. Compare-and-set in a small loop because the merge queue, a
   * review route and this hook write the same record.
   */
  async function recordHead(
    repoKey: string,
    branch: string,
    sha: string,
    now: number,
  ): Promise<PullRecord | undefined> {
    const repo = store.repo(repoKey);

    for (let attempt = 0; attempt < 5; attempt++) {
      const current = (await repo.pulls.list()).find(
        (pull) => pull.state === "open" && pull.headRef === branch,
      );
      if (!current) return undefined;
      if (current.headSha === sha && current.lastPushAt === now) return current;

      // Measured before the write, so the new head never appears in a list without its
      // size. A failure leaves the old `stats` stale, which readers treat as unmeasured.
      const stats = await computePullStats(enroute, repoKey, {
        number: current.number,
        headSha: sha,
        baseSha: current.baseSha,
        ...(current.headRepo !== undefined ? { headRepo: current.headRepo } : {}),
      });
      const next: PullRecord = {
        ...current,
        headSha: sha,
        updatedAt: now,
        lastPushAt: now,
        version: current.version + 1,
        ...(stats ? { stats } : {}),
      };
      try {
        await repo.pulls.put(next, current.version);
        // 0054: a push never resets the draft state, so `draft` is carried through
        // untouched rather than recomputed.
        return next;
      } catch {
        // Another writer got there first; re-read and retry.
      }
    }

    log.warn("could not record the new head of a proposal", { repo: repoKey, branch });
    return undefined;
  }

  async function closeForBranch(
    repoKey: string,
    branch: string,
    now: number,
  ): Promise<PullRecord | undefined> {
    const repo = store.repo(repoKey);
    const current = (await repo.pulls.list()).find(
      (pull) => pull.state === "open" && pull.headRef === branch,
    );
    if (!current) return undefined;

    const next: PullRecord = {
      ...current,
      state: "closed",
      closedAt: now,
      updatedAt: now,
      version: current.version + 1,
    };
    try {
      await repo.pulls.put(next, current.version);
      return next;
    } catch {
      log.warn("could not close the pull request of a deleted proposal", {
        repo: repoKey,
        branch,
      });
      return undefined;
    }
  }

  /**
   * Delete proposal branches that nobody can reach any more (0053).
   *
   * The condition is both halves of the decision: no open pull request *and* no push for
   * ninety days. With the 1:1 mapping a branch with an open pull request is still a live
   * proposal however old it is, so this removes the leftovers of a close whose branch
   * delete failed, not abandoned work.
   */
  async function expire(repoKey: string, now: number): Promise<string[]> {
    const pulls = await store.repo(repoKey).pulls.list();
    if (!proposalPulls(pulls).length) return [];

    let refs;
    try {
      refs = (await enroute.listRefs(repoKey, [PROPOSAL_PREFIX])).refs;
    } catch (error) {
      log.warn("could not list proposal branches to expire", {
        repo: repoKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }

    const messages: string[] = [];
    for (const ref of refs) {
      if (!isProposalRef(ref.name)) continue;
      const branch = proposalBranch(ref.name);
      const related = pulls.filter((pull) => pull.headRef === branch);
      if (related.some((pull) => pull.state === "open")) continue;

      const last = related.length
        ? related.reduce((latest, pull) => Math.max(latest, pull.lastPushAt ?? pull.updatedAt), 0)
        : (ref.updatedAt ?? 0);
      if (last === 0 || now - last < PROPOSAL_IDLE_SECONDS) continue;

      try {
        await enroute.updateRefs(repoKey, [{ refname: ref.name, oldObjectId: ref.objectId }]);
        messages.push(`Deleted idle proposal branch ${branch}`);
      } catch (error) {
        log.warn("could not delete an idle proposal branch", {
          repo: repoKey,
          branch,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return messages;
  }

  return {
    openCount,

    async afterPush(push) {
      const messages: string[] = [];

      for (const command of push.commands) {
        const refname = command.refname;
        if (!isProposalRef(refname)) continue;
        const branch = proposalBranch(refname);
        const owner = proposalOwner(refname) ?? "";

        if (command.newObjectId === undefined) {
          // 0056: with the branch gone the pull request has nothing to point at.
          const closed = await closeForBranch(push.repoKey, branch, push.now);
          if (closed) messages.push(`Closed pull request #${closed.number} (branch deleted)`);
          continue;
        }

        if (command.oldObjectId === undefined) {
          const open = (await store.repo(push.repoKey).pulls.list()).find(
            (pull) => pull.state === "open" && pull.headRef === branch,
          );
          if (open) {
            await recordHead(push.repoKey, branch, command.newObjectId, push.now);
            continue;
          }

          // The owner segment is the branch's account (0050); the subject is the
          // pusher's when the pusher is that account, and otherwise marks the push as
          // one Enroute admitted for somebody else.
          const author: Actor = {
            sub:
              push.actor.login === owner && push.actor.sub
                ? push.actor.sub
                : `enroute:${push.actor.sub || owner}`,
            login: owner,
          };
          const created = await openDraft({
            repoKey: push.repoKey,
            branch,
            sha: command.newObjectId,
            author,
            now: push.now,
          });
          if (created) {
            messages.push(
              `Pull request #${created.number} (draft): ${publicUrl}/${push.repoKey}/pull/${created.number}`,
            );
          }
          continue;
        }

        await recordHead(push.repoKey, branch, command.newObjectId, push.now);
      }

      messages.push(...(await expire(push.repoKey, push.now)));
      return messages;
    },
  };
}
