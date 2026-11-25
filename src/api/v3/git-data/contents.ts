import type { PathChange } from "../../../enroute/api/commits";
import type { TokenClaims } from "../../../enroute/hooks/token";
import { EnrouteError } from "../../../enroute/grpc/status";
import { readTreeModes } from "../../../enroute/git/tree";
import { actorFromClaims, apiUrl, htmlUrl, iso, nodeId, type ApiDeps } from "../helpers";

/** What one write to a branch needs, and what it learned. */
interface BranchWrite {
  ok: boolean;
  status: number;
  message?: string;
  branch?: string;
  tip?: string;
  commitId?: string;
  entries?: Array<{ path: string; kind: string; objectId: string }>;
}

/**
 * Make one commit on a branch, applying the policy a push would meet.
 *
 * `CreateCommit` runs no `pre_receive` (Enroute's contract says so, and names "an edit in
 * a browser" as its use), so this is where write policy lives for every content write:
 * the branch must exist, a protection rule that forbids direct pushes refuses the write,
 * and when the caller names the blob it read (`expectPath`/`expectSha`) the write is a
 * compare-and-swap rather than a blind overwrite. File modes are preserved from the tree.
 */
export async function commitOnBranch(
  deps: ApiDeps,
  target: { key: string; claims: TokenClaims },
  input: {
    requestedBranch?: string;
    message: string;
    changes: PathChange[];
    /** The file the caller read; its blob must still be `expectSha`. */
    expectPath?: string;
    expectSha?: string;
  },
): Promise<BranchWrite> {
  const requested = input.requestedBranch?.trim() ?? "";
  const { refs } = await deps.enroute.listRefs(target.key);
  const recorded = (await deps.store.repositories.get(target.key))?.defaultBranch;
  const wanted = requested || (recorded ?? "refs/heads/main").replace(/^refs\/heads\//, "");
  const refname = `refs/heads/${wanted}`;
  const tip = refs.find((ref) => ref.name === refname)?.objectId;
  // A tag names a commit too, but a commit cannot be written onto one: the branch is the
  // only ref `CreateCommit` moves.
  if (!tip) {
    return {
      ok: false,
      status: 422,
      message: `${wanted} is not a branch of this repository.`,
    };
  }

  const protections = await deps.store.repo(target.key).protections.list();
  const rule = protections.find((candidate) =>
    candidate.pattern.endsWith("*")
      ? refname.startsWith(candidate.pattern.slice(0, -1))
      : candidate.pattern === refname,
  );
  if (rule && !rule.allowDirectPush) {
    return {
      ok: false,
      status: 409,
      message: `${refname} is protected: direct changes are not allowed. Open a pull request instead.`,
    };
  }

  const tree = await deps.enroute.listTree(target.key, tip);
  const byPath = new Map(tree.entries.map((entry) => [entry.path, entry]));

  if (input.expectPath !== undefined) {
    const entry = byPath.get(input.expectPath);
    if (entry?.kind === "tree") {
      return {
        ok: false,
        status: 422,
        message: "That path is a directory, not a file.",
      };
    }
    if (entry) {
      if (!input.expectSha) {
        return {
          ok: false,
          status: 422,
          message: "sha is required to replace a file: send the blob you read.",
        };
      }
      if (input.expectSha !== entry.objectId) {
        return {
          ok: false,
          status: 409,
          message: "The file has changed since it was read; reload and edit again.",
        };
      }
    } else if (input.expectSha) {
      // A blob was named but the path is gone: someone deleted or moved it since the read.
      return {
        ok: false,
        status: 409,
        message: "The file is no longer there; reload and edit again.",
      };
    }
  }

  for (const change of input.changes) {
    if (byPath.get(change.path)?.kind === "tree") {
      return {
        ok: false,
        status: 422,
        message: `${change.path} is a directory, not a file.`,
      };
    }
  }

  // A file's executable bit or symlink is part of what it is, and `ListTree` does not carry
  // the mode. A put keeps the mode it found, whether it overwrites a path or moves one:
  // renaming a script must not silently drop its executable bit.
  const writes = input.changes.some((change) => "put" in change);
  const modes = writes
    ? await readTreeModes(deps.enroute, target.key, tip).catch(() => undefined)
    : undefined;
  const movedFrom =
    input.expectPath !== undefined && !byPath.has(input.expectPath) ? undefined : input.expectPath;
  const changes: PathChange[] = input.changes.map((change) =>
    "put" in change
      ? {
          path: change.path,
          put: {
            content: change.put.content,
            mode:
              modes?.get(change.path) ??
              (movedFrom && movedFrom !== change.path ? modes?.get(movedFrom) : undefined) ??
              change.put.mode ??
              "regular",
          },
        }
      : change,
  );

  const actor = actorFromClaims(target.claims, deps.publicUrl);
  // `actorFromClaims` always derives an address; the fallback is here because the shared
  // Actor type leaves it optional and an Enroute identity may not be empty.
  const email = actor.email ?? `${actor.login}@users.noreply.${new URL(deps.publicUrl).hostname}`;
  const author = { name: actor.name || actor.login, email };

  let commit;
  try {
    commit = await deps.enroute.createCommit({
      key: target.key,
      branch: refname,
      expectedOldCommit: { commitId: tip },
      message: input.message,
      author,
      committer: { ...author },
      changes,
    });
  } catch (error) {
    if (error instanceof EnrouteError) {
      return {
        ok: false,
        status: 422,
        message: `Enroute refused the commit: ${error.message}`,
      };
    }
    throw error;
  }

  return {
    ok: true,
    status: 200,
    branch: wanted,
    tip,
    commitId: commit.commitId,
    entries: tree.entries,
  };
}

/** GitHub's commit document for a content write, which names the commit it made. */
export function commitBody(
  deps: ApiDeps,
  key: string,
  commitId: string,
  message: string,
  author: { name: string; email: string },
): Record<string, unknown> {
  return {
    sha: commitId,
    node_id: nodeId("Commit", commitId),
    message,
    url: apiUrl(deps, `/repos/${key}/git/commits/${commitId}`),
    html_url: htmlUrl(deps, `/${key}/commit/${commitId}`),
    author: { name: author.name, email: author.email, date: iso(deps.now()) },
    committer: {
      name: author.name,
      email: author.email,
      date: iso(deps.now()),
    },
  };
}
