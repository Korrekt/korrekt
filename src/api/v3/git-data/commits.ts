import type { EnrouteCommit, FileChange } from "../../../enroute/api/objects";
import type { CommitSignatureVerdict } from "../../../lib/commit-signature";
import { type ParsedKey, verificationJson, verifyCommit } from "../signing-keys";
import {
  apiUrl,
  commitMessage,
  htmlUrl,
  identityJson,
  nodeId,
  statusOf,
  userJson,
  type ApiDeps,
} from "../helpers";

export function loginFromEmail(email: string): string | null {
  const local = email.split("@")[0];
  return local && local !== "" ? local : null;
}

async function authorUser(deps: ApiDeps, identity: { email: string; name: string }) {
  const login = loginFromEmail(identity.email);
  return login ? await userJson(deps, login) : null;
}

export async function commitJson(
  deps: ApiDeps,
  key: string,
  commit: EnrouteCommit,
  keys?: ParsedKey[],
): Promise<Record<string, unknown>> {
  const url = apiUrl(deps, `/repos/${key}/commits/${commit.id}`);
  // git keeps the signature inside the commit object, so a verdict costs one object read.
  // A read that fails (a shallow clone, an object gone) leaves the commit unverified rather
  // than failing the listing it appears in.
  let verdict: CommitSignatureVerdict = { verified: false, reason: "unavailable" };
  try {
    verdict = await verifyCommit(deps, key, commit.id, keys);
  } catch {
    verdict = { verified: false, reason: "unavailable" };
  }

  return {
    sha: commit.id,
    node_id: nodeId("Commit", commit.id),
    commit: {
      author: identityJson(commit.author),
      committer: identityJson(commit.committer),
      message: commitMessage(commit),
      tree: {
        sha: commit.treeId,
        url: apiUrl(deps, `/repos/${key}/git/trees/${commit.treeId}`),
      },
      url: apiUrl(deps, `/repos/${key}/git/commits/${commit.id}`),
      comment_count: 0,
      verification: verificationJson(verdict),
    },
    url,
    html_url: htmlUrl(deps, `/${key}/commit/${commit.id}`),
    comments_url: apiUrl(deps, `/repos/${key}/commits/${commit.id}/comments`),
    author: await authorUser(deps, commit.author),
    committer: await authorUser(deps, commit.committer),
    parents: commit.parentIds.map((parent) => ({
      sha: parent,
      url: apiUrl(deps, `/repos/${key}/commits/${parent}`),
      html_url: htmlUrl(deps, `/${key}/commit/${parent}`),
    })),
  };
}

export function gitCommitJson(
  deps: ApiDeps,
  key: string,
  commit: EnrouteCommit,
): Record<string, unknown> {
  return {
    sha: commit.id,
    node_id: nodeId("Commit", commit.id),
    url: apiUrl(deps, `/repos/${key}/git/commits/${commit.id}`),
    html_url: htmlUrl(deps, `/${key}/commit/${commit.id}`),
    author: identityJson(commit.author),
    committer: identityJson(commit.committer),
    message: commitMessage(commit),
    tree: {
      sha: commit.treeId,
      url: apiUrl(deps, `/repos/${key}/git/trees/${commit.treeId}`),
    },
    parents: commit.parentIds.map((parent) => ({
      sha: parent,
      url: apiUrl(deps, `/repos/${key}/git/commits/${parent}`),
      html_url: htmlUrl(deps, `/${key}/commit/${parent}`),
    })),
  };
}

export function changeJson(
  deps: ApiDeps,
  key: string,
  change: FileChange,
): Record<string, unknown> {
  return {
    filename: change.path,
    status: statusOf(change),
    additions: 0,
    deletions: 0,
    changes: 0,
    sha: change.newObjectId ?? change.oldObjectId ?? "",
    blob_url: apiUrl(
      deps,
      `/repos/${key}/git/blobs/${change.newObjectId ?? change.oldObjectId ?? ""}`,
    ),
    raw_url: htmlUrl(deps, `/${key}/raw/${change.path}`),
    contents_url: apiUrl(deps, `/repos/${key}/contents/${change.path}`),
  };
}

export async function commitsPage(
  deps: ApiDeps,
  key: string,
  sha: string,
  page: number,
  perPage: number,
): Promise<{ commits: EnrouteCommit[]; nextPageToken: string }> {
  let token = "";

  for (let current = 1; current <= page; current++) {
    const result = await deps.enroute.listCommits(key, sha, {
      limit: perPage,
      pageToken: token,
    });

    if (current === page) return result;
    if (result.nextPageToken === "") return { commits: [], nextPageToken: "" };
    token = result.nextPageToken;
  }

  return { commits: [], nextPageToken: "" };
}
