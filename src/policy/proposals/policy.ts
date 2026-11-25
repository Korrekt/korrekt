/**
 * The policy the hook calls: the quota count a `pre_receive` decision needs, and what a
 * landed push leaves behind. Everything here runs on `post_receive`, which cannot refuse,
 * so a failure is logged and the push stands.
 */

import type { Actor } from "../../store/types";
import { closeForBranch, recordHead } from "./head";
import { openDraft } from "./draft";
import { expireProposalBranches } from "./expire";
import { isProposalRef, openProposalCount, proposalBranch, proposalOwner } from "./shared";
import type { ProposalPolicy, ProposalPolicyOptions } from "./types";

export function createProposalPolicy(options: ProposalPolicyOptions): ProposalPolicy {
  const { store, publicUrl } = options;

  async function openCount(repoKey: string, login: string): Promise<number> {
    return openProposalCount(await store.repo(repoKey).pulls.list(), login);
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
          const closed = await closeForBranch(options, push.repoKey, branch, push.now);
          if (closed) messages.push(`Closed pull request #${closed.number} (branch deleted)`);
          continue;
        }

        if (command.oldObjectId === undefined) {
          const open = (await store.repo(push.repoKey).pulls.list()).find(
            (pull) => pull.state === "open" && pull.headRef === branch,
          );
          if (open) {
            await recordHead(options, push.repoKey, branch, command.newObjectId, push.now);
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
          const created = await openDraft(options, {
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

        await recordHead(options, push.repoKey, branch, command.newObjectId, push.now);
      }

      messages.push(...(await expireProposalBranches(options, push.repoKey, push.now)));
      return messages;
    },
  };
}
