import type { EnrouteClient } from "../enroute/api/client";
import type { PathChange } from "../enroute/api/commits";
import { readTreeModes } from "../enroute/git/tree";

/**
 * A squash merge is a new single-parent commit whose tree is the reviewed
 * head's tree (D21). Enroute runs no `pre_receive` for `CreateCommit`, because
 * the caller is the application, so the merge route must have run the same
 * policy checks before calling this.
 */

export class MergeRefused extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MergeRefused";
    this.status = status;
  }
}

export interface ApprovalVerdict {
  satisfied: boolean;
  message: string;
}

/**
 * The requirement a branch may state about the conversation (0102).
 *
 * It is listed with the approval requirements and is not one, so the one word lets the
 * merge pane count conversations where it counts approvals.
 */
export const THREADS_REQUIREMENT = "threads";

/**
 * The one refusal shape for an unmet approval requirement. The merge box, the
 * REST merge endpoint, GraphQL's `mergeStateStatus` and the merge queue all ask
 * the same evaluator, so they must answer with the same status and sentence.
 */
export function approvalRefusal(verdict: ApprovalVerdict | undefined): MergeRefused | undefined {
  if (!verdict || verdict.satisfied) return undefined;
  return new MergeRefused(405, verdict.message);
}

const MAX_CHANGES = 1000;
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

export interface SquashMergeInput {
  key: string;
  number: number;
  title: string;
  body: string;
  headSha: string;
  /** Fully qualified, e.g. `refs/heads/main`. */
  targetRef: string;
  /** The target tip the reviewer was shown. */
  targetTip: string;
  author: { name: string; email: string };
  merger: { name: string; email: string };
}

export async function squashMerge(
  client: EnrouteClient,
  input: SquashMergeInput,
): Promise<{ commitId: string; treeId: string; message: string }> {
  const diff = await client.diffCommit(input.key, input.headSha, input.targetTip);
  if (diff.truncated) {
    throw new MergeRefused(
      422,
      "The diff is too large to merge safely; merge it from a checkout instead.",
    );
  }
  if (diff.changes.length === 0) {
    throw new MergeRefused(422, "There are no changes to merge.");
  }
  if (diff.changes.length > MAX_CHANGES) {
    throw new MergeRefused(
      422,
      `The change touches ${diff.changes.length} paths, more than the ${MAX_CHANGES} the merge path accepts.`,
    );
  }

  const modes = await readTreeModes(client, input.key, input.headSha);
  const changes: PathChange[] = [];
  let bytes = 0;

  for (const change of diff.changes) {
    if (!change.newObjectId) {
      changes.push({ path: change.path, delete: true });
      continue;
    }

    const object = await client.getObject(input.key, change.newObjectId, {
      maxBytes: MAX_REQUEST_BYTES - bytes,
    });
    bytes += object.data.length;
    if (bytes > MAX_REQUEST_BYTES) {
      throw new MergeRefused(422, "The change is larger than the 32 MiB merge limit.");
    }

    changes.push({
      path: change.path,
      put: {
        content: object.data,
        mode: modes.get(change.path) ?? "regular",
      },
    });
  }

  const trailer = input.body.trim();
  const message = `${input.title} (#${input.number})${trailer ? `\n\n${trailer}` : ""}\n`;

  const commit = await client.createCommit({
    key: input.key,
    branch: input.targetRef,
    expectedOldCommit: { commitId: input.targetTip },
    message,
    author: { ...input.author },
    committer: { ...input.merger },
    changes,
  });

  // The message is returned as well as sent: the caller announces the commit, and
  // `head_commit` must say exactly what the commit says.
  return { commitId: commit.commitId, treeId: commit.treeId, message };
}
