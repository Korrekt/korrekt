import type { Context } from "hono";
import type { Hono } from "hono";

import type { EnrouteCommit, FileChange, TreeEntry } from "../../enroute/api/objects";
import type { PathChange } from "../../enroute/api/commits";
import type { TokenClaims } from "../../enroute/hooks/token";
import type { EnrouteRef } from "../../enroute/api/refs";
import { EnrouteError } from "../../enroute/grpc/status";
import { CHECK_CONCLUSIONS, combinedStatus, type ContextResult } from "../../policy/checks";
import type { CheckConclusion, CheckRunRecord, RepoStore, StatusRecord } from "../../store/types";
import { readTreeModes, type GitFileMode } from "../../enroute/git/tree";
import { mediaTypeFor } from "../../lib/media-type";
import { announceCommit } from "./commit-events";
import { diffText, patchText, renderChanges, sendDiff } from "./diffs";
import type { CommitSignatureVerdict } from "../../lib/commit-signature";
import { loadSigningKeys, type ParsedKey, verificationJson, verifyCommit } from "./signing-keys";
import {
  actorFromClaims,
  apiError,
  apiUrl,
  branchName,
  commitMessage,
  commitTimestamp,
  htmlUrl,
  identityJson,
  iso,
  loadRepo,
  nodeId,
  numericId,
  paginate,
  pagination,
  readCommit,
  repositoryJson,
  unprocessable,
  resolveRef,
  sendJson,
  setLink,
  statusOf,
  userJson,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

function restAfterRepoPath(
  c: { req: { path: string; param: (name: string) => string | undefined } },
  suffix: string,
): string {
  const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}${suffix}`;
  const index = c.req.path.indexOf(marker);
  if (index === -1) return "";
  return decodeURIComponent(c.req.path.slice(index + marker.length).replace(/^\/+/, ""));
}

function loginFromEmail(email: string): string | null {
  const local = email.split("@")[0];
  return local && local !== "" ? local : null;
}

async function authorUser(deps: ApiDeps, identity: { email: string; name: string }) {
  const login = loginFromEmail(identity.email);
  return login ? await userJson(deps, login) : null;
}

async function commitJson(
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

function gitCommitJson(deps: ApiDeps, key: string, commit: EnrouteCommit): Record<string, unknown> {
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

function refJson(deps: ApiDeps, key: string, ref: EnrouteRef): Record<string, unknown> {
  return {
    ref: ref.name,
    node_id: nodeId("Ref", ref.name),
    url: apiUrl(deps, `/repos/${key}/git/refs/${ref.name.replace(/^refs\//, "")}`),
    object: {
      type: "commit",
      sha: ref.objectId,
      url: apiUrl(deps, `/repos/${key}/git/commits/${ref.objectId}`),
    },
  };
}

function protectedRef(protections: Array<{ pattern: string }>, refname: string): boolean {
  return protections.some((rule) =>
    rule.pattern.endsWith("*")
      ? refname.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === refname,
  );
}

function treeMode(kind: "blob" | "tree"): string {
  return kind === "tree" ? "040000" : "100644";
}

function fileUrl(deps: ApiDeps, key: string, ref: string, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return htmlUrl(deps, `/${key}/blob/${ref}/${encoded}`);
}

interface TreeLevel {
  sha: string;
  /** The branch or tag `treeish` named, or the object id when it named none. */
  ref: string;
  /** Everything the walk returned, named from the root of the tree it read. */
  walk: TreeEntry[];
  /** The entries one level under `path`, named from that same root. */
  entries: TreeEntry[];
  truncated: boolean;
}

/**
 * One directory, read once for `GET /git/trees/:sha` and for `GET /contents`.
 *
 * `ListTree` walks every path under the tree it was given and names each from that tree's
 * root, breadth first (`proto/enroute/api/v1alpha1/object.proto`), so the entries one level
 * under `path` are a selection from one answer rather than a second request. The
 * `truncated` on that answer belongs to every listing drawn from it: the entries are then a
 * prefix of the tree rather than the whole of it, and a caller that draws them anyway has
 * to say so. Two renderings of one directory is how the two would come to disagree.
 */
async function readTreeLevel(
  deps: ApiDeps,
  key: string,
  treeish: string | undefined,
  path = "",
): Promise<TreeLevel | undefined> {
  const resolved = await resolveRef(deps, key, treeish);
  if (!resolved) return undefined;

  const tree = await deps.enroute.listTree(key, resolved.sha);
  const prefix = path === "" ? "" : `${path}/`;
  const entries = tree.entries.filter(
    (entry) => entry.path.startsWith(prefix) && !entry.path.slice(prefix.length).includes("/"),
  );

  return {
    sha: resolved.sha,
    ref: resolved.name,
    walk: tree.entries,
    entries,
    truncated: tree.truncated,
  };
}

function changeJson(deps: ApiDeps, key: string, change: FileChange): Record<string, unknown> {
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

async function commitsPage(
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

/**
 * The parts of `git check-ref-format` that a caller gets wrong: `..`, a trailing `/` or
 * `.lock`, a path segment starting with `.`, `@{`, and the characters git reserves. A
 * permissive regex here would let a name through that git itself then refuses, and the
 * error would arrive from the wrong layer.
 */
export function isValidRefName(name: string): boolean {
  if (!name.startsWith("refs/heads/") && !name.startsWith("refs/tags/")) return false;
  if (name.endsWith("/") || name.endsWith(".") || name.includes("..")) return false;
  if (name.includes("@{") || name.includes("//")) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return false;
  return name
    .slice("refs/".length)
    .split("/")
    .every(
      (segment) => segment.length > 0 && !segment.startsWith(".") && !segment.endsWith(".lock"),
    );
}

async function readJson(c: Context): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

function checkRunJson(deps: ApiDeps, key: string, run: CheckRunRecord): Record<string, unknown> {
  return {
    id: numericId(run.id),
    node_id: nodeId("CheckRun", run.id),
    name: run.name,
    head_sha: run.headSha,
    status: run.status,
    conclusion: run.conclusion ?? null,
    external_id: run.externalId ?? null,
    details_url: run.detailsUrl ?? null,
    started_at: run.startedAt ? iso(run.startedAt) : null,
    completed_at: run.completedAt ? iso(run.completedAt) : null,
    output: {
      title: run.output?.title ?? null,
      summary: run.output?.summary ?? null,
    },
    check_suite: { id: suiteIdFor(key, run.headSha) },
    app: { slug: run.runner ? "korrekt-runner" : "korrekt" },
    url: apiUrl(deps, `/repos/${key}/check-runs/${run.id}`),
  };
}

/**
 * A suite is the set of checks reported for one commit. Every report arrives through the
 * same writer (D38), so there is one suite per commit rather than one per app — and its id
 * is derived from the commit, which is how `check-runs` and `check-suites` name the same
 * suite instead of each inventing one.
 */
function suiteIdFor(key: string, headSha: string): number {
  return numericId(`${key}:${headSha}:suite`);
}

/** The runs a suite covers: exactly what `check-runs` lists for the same commit. */
async function runsFor(repo: RepoStore, sha: string): Promise<CheckRunRecord[]> {
  return (await repo.checkRuns.list())
    .filter((run) => run.headSha === sha)
    .sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0));
}

const FAILING_CONCLUSIONS: CheckConclusion[] = [
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
];

/** The worst conclusion any run reached, said in that run's own words. */
function suiteConclusion(runs: CheckRunRecord[]): CheckConclusion {
  const failing = runs.find(
    (run) => run.conclusion && FAILING_CONCLUSIONS.includes(run.conclusion),
  );
  if (failing?.conclusion) return failing.conclusion;
  if (runs.every((run) => run.conclusion === "skipped")) return "skipped";
  if (runs.every((run) => run.conclusion === "success")) return "success";
  return "neutral";
}

function checkSuiteJson(
  deps: ApiDeps,
  key: string,
  sha: string,
  repository: Record<string, unknown>,
  runs: CheckRunRecord[],
): Record<string, unknown> {
  const id = suiteIdFor(key, sha);
  const running = runs.find((run) => run.status !== "completed");
  const started = runs.map((run) => run.startedAt ?? deps.now());
  const finished = runs.map((run) => run.completedAt ?? run.startedAt ?? deps.now());

  return {
    id,
    node_id: nodeId("CheckSuite", id),
    // The projection records a commit, not the branch it arrived on, so the branch is
    // unknown here rather than guessed from whichever ref happens to point at the commit.
    head_branch: null,
    head_sha: sha,
    status: running ? running.status : "completed",
    conclusion: running ? null : suiteConclusion(runs),
    url: apiUrl(deps, `/repos/${key}/check-suites/${id}`),
    // GitHub's sentinel for "no base was recorded"; Korrekt has no suite record to hold one.
    before_sha: "0".repeat(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(sha) ? sha.length : 40),
    after_sha: sha,
    pull_requests: [],
    app: { slug: "korrekt" },
    repository,
    created_at: iso(Math.min(...started)),
    updated_at: iso(Math.max(...finished)),
    latest_check_runs_count: runs.length,
    check_runs_url: apiUrl(deps, `/repos/${key}/check-suites/${id}/check-runs`),
  };
}

/** The suite a numeric id names, found the same way `check-suites` builds it. */
async function suiteByProviderId(
  repo: RepoStore,
  key: string,
  id: string,
): Promise<{ sha: string; runs: CheckRunRecord[] } | undefined> {
  const runs = await repo.checkRuns.list();
  const sha = [...new Set(runs.map((run) => run.headSha))].find(
    (candidate) => String(suiteIdFor(key, candidate)) === id,
  );
  return sha ? { sha, runs: await runsFor(repo, sha) } : undefined;
}

async function statusJson(
  deps: ApiDeps,
  key: string,
  status: StatusRecord,
): Promise<Record<string, unknown>> {
  return {
    id: numericId(status.id),
    node_id: nodeId("StatusContext", status.id),
    state: status.state,
    context: status.context,
    description: status.description ?? null,
    target_url: status.targetUrl ?? null,
    creator: await userJson(deps, status.creator),
    created_at: iso(status.createdAt),
    updated_at: iso(status.createdAt),
    url: apiUrl(deps, `/repos/${key}/commits/${status.sha}/statuses`),
  };
}

export function registerGitDataRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── refs ────────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/git/refs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const { refs } = await deps.enroute.listRefs(loaded.key);
    return sendJson(
      c,
      refs.map((ref) => refJson(deps, loaded.key, ref)),
    );
  });

  const refHandler = async (c: Parameters<typeof loadRepo>[0]) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const suffix = c.req.path.includes("/git/ref/")
      ? restAfterRepoPath(c, "/git/ref")
      : restAfterRepoPath(c, "/git/refs");
    const { refs } = await deps.enroute.listRefs(loaded.key);
    const matches = suffix ? refs.filter((ref) => ref.name === `refs/${suffix}`) : refs;
    const prefixed = suffix
      ? matches.length > 0
        ? matches
        : refs.filter((ref) => ref.name.startsWith(`refs/${suffix}/`))
      : matches;

    if (suffix && prefixed.length === 0) {
      return c.json({ message: "Not Found" }, 404);
    }

    const answer = prefixed.map((ref) => refJson(deps, loaded.key, ref));
    return sendJson(c, suffix && answer.length === 1 ? answer[0] : answer);
  };

  /**
   * Creating a ref is how `gh issue develop` starts a branch, and how any script makes one
   * without a working copy. Enroute refuses the same things a push would — a missing
   * object, a funny name, a branch that already exists — and those refusals are passed
   * through rather than translated, because they are the useful part of the answer.
   */
  api.post("/repos/:owner/:repo/git/refs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const requested = typeof body.ref === "string" ? body.ref.trim() : "";
    const sha = typeof body.sha === "string" ? body.sha.trim() : "";
    if (!requested || !sha) return unprocessable(c, "ref and sha are required.");

    const refname = requested.startsWith("refs/") ? requested : `refs/heads/${requested}`;
    if (!isValidRefName(refname)) {
      return unprocessable(c, "That ref name is not valid.");
    }

    let outcome;
    try {
      [outcome] = await deps.enroute.updateRefs(loaded.key, [{ refname, newObjectId: sha }]);
    } catch (error) {
      if (error instanceof EnrouteError) {
        return apiError(c, 422, `Enroute refused the ref: ${error.message}`);
      }
      throw error;
    }
    if (outcome?.rejection) {
      // 422 for a bad name, 409 for "it already exists": gh surfaces the reason either way.
      const status = outcome.rejection.reason === "REASON_ALREADY_EXISTS" ? 409 : 422;
      return apiError(c, status, outcome.rejection.message || outcome.rejection.reason);
    }

    return sendJson(c, refJson(deps, loaded.key, { name: refname, objectId: sha }), 201);
  });

  /**
   * Deleting a branch or tag. An update with no new object id is Enroute's delete, and
   * `UpdateRefs` is where D11 keeps deletions: a merge may never travel this route.
   *
   * Protection is checked here because `UpdateRefs` runs no `pre_receive`; without it the
   * settings page would promise to block deletions the API then performs anyway. The
   * default branch is left to Enroute's `REASON_DELETE_CURRENT`, which is a property of
   * the repository rather than of a rule list.
   */
  api.delete("/repos/:owner/:repo/git/refs/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const refname = `refs/${restAfterRepoPath(c, "/git/refs")}`;
    if (!isValidRefName(refname)) {
      return unprocessable(c, "That ref name is not valid.");
    }

    const protections = await deps.store.repo(loaded.key).protections.list();
    const rule = protections.find((candidate) =>
      candidate.pattern.endsWith("*")
        ? refname.startsWith(candidate.pattern.slice(0, -1))
        : candidate.pattern === refname,
    );
    if (rule?.blockDelete) {
      return apiError(c, 422, `${refname} is protected: deletions are blocked.`);
    }

    // A delete has to name the commit it expects to find: `RefUpdate` treats an unset
    // `newObjectId` as a delete and refuses one without `oldObjectId`, exactly as a push
    // refuses to move a ref it has not seen.
    let current: string | undefined;
    try {
      const refs = await deps.enroute.listRefs(loaded.key, [refname]);
      current = refs.refs.find((candidate) => candidate.name === refname)?.objectId;
    } catch (error) {
      if (error instanceof EnrouteError) {
        return apiError(c, 502, `The forge could not be reached: ${error.message}`);
      }
      throw error;
    }
    if (!current) return c.json({ message: "Not Found" }, 404);

    let outcome;
    try {
      [outcome] = await deps.enroute.updateRefs(loaded.key, [{ refname, oldObjectId: current }]);
    } catch (error) {
      if (error instanceof EnrouteError) {
        return apiError(c, 422, `Enroute refused the deletion: ${error.message}`);
      }
      throw error;
    }
    if (outcome?.rejection) {
      return apiError(c, 422, outcome.rejection.message || outcome.rejection.reason);
    }

    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/git/refs/*", refHandler);
  api.get("/repos/:owner/:repo/git/ref/*", refHandler);

  // ── commits ─────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/git/commits/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const commit = await readCommit(deps, loaded.key, c.req.param("sha"));
    if (!commit) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, gitCommitJson(deps, loaded.key, commit));
  });

  api.get("/repos/:owner/:repo/commits", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const resolved = await resolveRef(deps, loaded.key, c.req.query("sha"));
    if (!resolved) return c.json({ message: "Not Found" }, 404);

    const page = pagination(c);
    const result = await commitsPage(deps, loaded.key, resolved.sha, page.page, page.perPage);

    if (result.nextPageToken) {
      const url = new URL(c.req.url);
      url.searchParams.set("page", String(page.page + 1));
      url.searchParams.set("per_page", String(page.perPage));
      c.header("Link", `<${url.toString()}>; rel="next"`);
    }

    // One key set for the page: parsing keys is the expensive half, verifying is not.
    const keys = await loadSigningKeys(deps);
    return sendJson(
      c,
      await Promise.all(result.commits.map((commit) => commitJson(deps, loaded.key, commit, keys))),
    );
  });

  api.get("/repos/:owner/:repo/commits/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const raw = c.req.param("sha");
    const accept = c.req.header("accept") ?? "";
    const suffix = raw.endsWith(".patch") ? "patch" : raw.endsWith(".diff") ? "diff" : undefined;
    const format =
      suffix ??
      (accept.includes("vnd.github") && accept.includes("patch")
        ? "patch"
        : accept.includes("vnd.github") && accept.includes("diff")
          ? "diff"
          : undefined);
    const ref = suffix ? raw.slice(0, -suffix.length - 1) : raw;

    const resolved = await resolveRef(deps, loaded.key, ref);
    if (!resolved) return c.json({ message: "Not Found" }, 404);

    const commit = await readCommit(deps, loaded.key, resolved.sha);
    if (!commit) return c.json({ message: "Not Found" }, 404);

    const diff = await deps.enroute.diffCommit(loaded.key, commit.id);
    if (format) {
      const rendered = await renderChanges(deps, loaded.key, diff.changes);
      const body = diffText(rendered.files);
      return sendDiff(
        c,
        format === "patch"
          ? patchText(body, {
              sha: commit.id,
              author: commit.author,
              date: commitTimestamp(commit),
              subject: commit.summary,
            })
          : body,
      );
    }

    const rendered = await renderChanges(deps, loaded.key, diff.changes);
    const json = await commitJson(deps, loaded.key, commit);
    json.files = diff.changes.map((change, index) => {
      const stat = rendered.stats[index];
      return {
        ...changeJson(deps, loaded.key, change),
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        changes: (stat?.additions ?? 0) + (stat?.deletions ?? 0),
      };
    });
    json.stats = {
      additions: rendered.stats.reduce((total, stat) => total + stat.additions, 0),
      deletions: rendered.stats.reduce((total, stat) => total + stat.deletions, 0),
      total: diff.changes.length,
    };

    return sendJson(c, json);
  });

  // ── contributors ───────────────────────────────────────────────────────
  // `contributors_url` is advertised by `repositoryJson`, so it must answer. An empty list
  // is an answer; a 404 teaches a client that the repository is broken.

  /**
   * The authors the commit log proves, and nothing else. There is no user table (D3), so a
   * commit author is matched to a login by the local part of the email — the same rule
   * `commitJson` uses for `author`, so the two views agree. A commit whose author email has
   * no local part contributes no contributor rather than being invented.
   *
   * The scan is bounded (D27): `contributions` counts commits in the scanned history, not a
   * lifetime total, which is what keeps an unindexed forge answering instead of hanging.
   */
  const CONTRIBUTOR_SCAN = 100;
  api.get("/repos/:owner/:repo/contributors", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const counts = new Map<string, number>();
    const resolved = await resolveRef(deps, loaded.key);
    if (resolved) {
      const { commits } = await deps.enroute.listCommits(loaded.key, resolved.sha, {
        limit: CONTRIBUTOR_SCAN,
      });
      for (const commit of commits) {
        const login = loginFromEmail(commit.author.email);
        if (login) counts.set(login, (counts.get(login) ?? 0) + 1);
      }
    }

    const items = await Promise.all(
      [...counts.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .map(async ([login, contributions]) => ({
          ...(await userJson(deps, login)),
          contributions,
        })),
    );

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  // ── checks and statuses ────────────────────────────────────────────────
  // These report the check runs a pipeline's jobs produced (D41); a commit nobody built
  // answers an empty list, never a 404, so `gh pr checks` and editor status views work on
  // a repository that has no CI configured.
  /** The commit a `/commits/:ref/...` route is about: a sha, a branch or a tag. */
  const commitShaFor = async (c: Parameters<typeof loadRepo>[0], key: string) => {
    const requested = c.req.param("ref") ?? "";
    const resolved = await resolveRef(deps, key, requested).catch(() => undefined);
    return resolved?.sha ?? requested;
  };

  api.get("/repos/:owner/:repo/commits/:ref/check-runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const runs = await runsFor(deps.store.repo(loaded.key), sha);

    const filter = c.req.query("check_name");
    const matching = filter ? runs.filter((run) => run.name === filter) : runs;
    return sendJson(c, {
      total_count: matching.length,
      check_runs: matching.map((run) => checkRunJson(deps, loaded.key, run)),
    });
  });

  /**
   * The suites that exist for a commit, built from the same runs `check-runs` lists. A
   * commit nobody reported on has no suite, which is an empty list rather than a fabricated
   * one; `total_count` is the length of what is returned, always.
   */
  api.get("/repos/:owner/:repo/commits/:ref/check-suites", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const runs = await runsFor(deps.store.repo(loaded.key), sha);
    const suites =
      runs.length === 0
        ? []
        : [
            checkSuiteJson(
              deps,
              loaded.key,
              sha,
              await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
              runs,
            ),
          ];
    return sendJson(c, { total_count: suites.length, check_suites: suites });
  });

  // The two URLs a suite document advertises. Without them the suite would point at
  // itself and 404, which is exactly the kind of advertised lie this module avoids.
  api.get("/repos/:owner/:repo/check-suites/:suite_id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const found = await suiteByProviderId(
      deps.store.repo(loaded.key),
      loaded.key,
      c.req.param("suite_id") ?? "",
    );
    if (!found) return c.json({ message: "Not Found" }, 404);

    return sendJson(
      c,
      checkSuiteJson(
        deps,
        loaded.key,
        found.sha,
        await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
        found.runs,
      ),
    );
  });

  api.get("/repos/:owner/:repo/check-suites/:suite_id/check-runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const found = await suiteByProviderId(
      deps.store.repo(loaded.key),
      loaded.key,
      c.req.param("suite_id") ?? "",
    );
    if (!found) return c.json({ message: "Not Found" }, 404);

    return sendJson(c, {
      total_count: found.runs.length,
      check_runs: found.runs.map((run) => checkRunJson(deps, loaded.key, run)),
    });
  });

  api.get("/repos/:owner/:repo/commits/:ref/status", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const combined = await combinedStatus(deps.store.repo(loaded.key), sha);
    return sendJson(c, {
      ...combined,
      sha,
      repository: await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
    });
  });

  api.get("/repos/:owner/:repo/commits/:ref/statuses", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const statuses = (await deps.store.repo(loaded.key).statuses.list())
      .filter((status) => status.sha === sha)
      .sort((left, right) => right.createdAt - left.createdAt);
    return sendJson(
      c,
      await Promise.all(statuses.map((status) => statusJson(deps, loaded.key, status))),
    );
  });

  /**
   * Reporting a result (D38). Accepted from any caller who may write the repository —
   * in practice a runner token, which is the same credential with a narrower claim.
   */
  api.post("/repos/:owner/:repo/check-runs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const headSha = typeof body.head_sha === "string" ? body.head_sha.trim() : "";
    const status = body.status;
    if (!name || !/^[A-Za-z0-9._ -]{1,100}$/.test(name)) {
      return unprocessable(c, "A check name is required (letters, digits, dot, dash, space).");
    }
    if (!/^[0-9a-f]{7,64}$/i.test(headSha)) {
      return unprocessable(c, "head_sha must be a commit id.");
    }
    if (status !== "queued" && status !== "in_progress" && status !== "completed") {
      return unprocessable(c, "status must be queued, in_progress or completed.");
    }
    const conclusion =
      typeof body.conclusion === "string" &&
      (CHECK_CONCLUSIONS as string[]).includes(body.conclusion)
        ? (body.conclusion as (typeof CHECK_CONCLUSIONS)[number])
        : undefined;
    if (status === "completed" && !conclusion) {
      return unprocessable(c, "A completed check needs a conclusion.");
    }

    const now = deps.now();
    const existing =
      typeof body.external_id === "string"
        ? (await deps.store.repo(loaded.key).checkRuns.list()).find(
            (run) => run.externalId === body.external_id,
          )
        : undefined;

    const run: CheckRunRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      version: (existing?.version ?? 0) + 1,
      name,
      headSha,
      status,
      ...(conclusion ? { conclusion } : {}),
      ...(typeof body.external_id === "string" ? { externalId: body.external_id } : {}),
      ...(typeof body.details_url === "string" ? { detailsUrl: body.details_url } : {}),
      startedAt: existing?.startedAt ?? now,
      ...(status === "completed" ? { completedAt: now } : {}),
      ...(typeof body.output === "object" && body.output !== null
        ? {
            output: {
              ...(typeof body.output.title === "string"
                ? { title: body.output.title.slice(0, 200) }
                : {}),
              ...(typeof body.output.summary === "string"
                ? { summary: body.output.summary.slice(0, 2000) }
                : {}),
            },
          }
        : {}),
      runner: loaded.claims.login,
    };
    await deps.store.repo(loaded.key).checkRuns.put(run, existing?.version ?? 0);

    return sendJson(c, checkRunJson(deps, loaded.key, run), 201);
  });

  api.patch("/repos/:owner/:repo/check-runs/:check_run_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    const requested = c.req.param("check_run_id") ?? "";
    // The JSON id is the numeric one `gh` sees; accept either that or the record id.
    const run =
      (await repo.checkRuns.get(requested)) ??
      (await repo.checkRuns.list()).find(
        (candidate) => String(numericId(candidate.id)) === requested,
      );
    if (!run) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const status =
      body.status === "queued" || body.status === "in_progress" || body.status === "completed"
        ? body.status
        : run.status;
    const conclusion =
      typeof body.conclusion === "string" &&
      (CHECK_CONCLUSIONS as string[]).includes(body.conclusion)
        ? (body.conclusion as (typeof CHECK_CONCLUSIONS)[number])
        : run.conclusion;
    if (status === "completed" && !conclusion) {
      return unprocessable(c, "A completed check needs a conclusion.");
    }

    const updated: CheckRunRecord = {
      ...run,
      status,
      ...(conclusion ? { conclusion } : {}),
      ...(typeof body.details_url === "string" ? { detailsUrl: body.details_url } : {}),
      ...(status === "completed" ? { completedAt: deps.now() } : {}),
      version: run.version + 1,
    };
    await repo.checkRuns.put(updated, run.version);
    return sendJson(c, checkRunJson(deps, loaded.key, updated));
  });

  api.post("/repos/:owner/:repo/statuses/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const state = body.state;
    const context = typeof body.context === "string" ? body.context.trim() : "default";
    if (state !== "error" && state !== "failure" && state !== "pending" && state !== "success") {
      return unprocessable(c, "state must be error, failure, pending or success.");
    }
    if (!context) return unprocessable(c, "A context is required.");

    const status: StatusRecord = {
      id: crypto.randomUUID(),
      version: 1,
      sha: c.req.param("sha") ?? "",
      state,
      context,
      ...(typeof body.description === "string"
        ? { description: body.description.slice(0, 140) }
        : {}),
      ...(typeof body.target_url === "string" ? { targetUrl: body.target_url } : {}),
      creator: loaded.claims.login,
      createdAt: deps.now(),
    };
    await deps.store.repo(loaded.key).statuses.put(status, 0);
    return sendJson(c, await statusJson(deps, loaded.key, status), 201);
  });

  // ── trees and blobs ─────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/git/trees/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const recursive = ["1", "true"].includes(c.req.query("recursive") ?? "");
    const level = await readTreeLevel(deps, loaded.key, c.req.param("sha"));
    if (!level) return c.json({ message: "Not Found" }, 404);

    const entries = recursive ? level.walk : level.entries;

    return sendJson(c, {
      sha: level.sha,
      url: apiUrl(deps, `/repos/${loaded.key}/git/trees/${level.sha}`),
      tree: entries.map((entry) => ({
        path: entry.path,
        mode: treeMode(entry.kind),
        type: entry.kind,
        sha: entry.objectId,
        // A tree entry carries the sha and the kind, not the blob's length. GitHub fills
        // `size` in; a zero here would be a length the server never counted, so the field
        // is absent and a client that needs it reads the blob.
        url: apiUrl(
          deps,
          `/repos/${loaded.key}/git/${entry.kind === "tree" ? "trees" : "blobs"}/${entry.objectId}`,
        ),
      })),
      truncated: level.truncated,
    });
  });

  api.get("/repos/:owner/:repo/git/blobs/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const object = await deps.enroute.getObject(loaded.key, c.req.param("sha"));
    if (object.header.kind !== "blob") return c.json({ message: "Not Found" }, 404);

    return sendJson(c, {
      sha: c.req.param("sha"),
      node_id: nodeId("Blob", c.req.param("sha")),
      size: object.header.size,
      url: apiUrl(deps, `/repos/${loaded.key}/git/blobs/${c.req.param("sha")}`),
      content: object.data.toBase64(),
      encoding: "base64",
    });
  });

  // ── branches and tags ───────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/branches", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const { refs } = await deps.enroute.listRefs(loaded.key, ["refs/heads/"]);
    const protections = await deps.store.repo(loaded.key).protections.list();
    const items = refs
      .filter((ref) => ref.name.startsWith("refs/heads/"))
      .map((ref) => ({
        name: ref.name.slice("refs/heads/".length),
        commit: {
          sha: ref.objectId,
          url: apiUrl(deps, `/repos/${loaded.key}/commits/${ref.objectId}`),
        },
        protected: protectedRef(protections, ref.name),
      }));

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  const branchHandler = async (c: Parameters<typeof loadRepo>[0]) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const name = restAfterRepoPath(c, "/branches");
    const { refs } = await deps.enroute.listRefs(loaded.key, [`refs/heads/${name}`]);
    const ref = refs.find((candidate) => candidate.name === `refs/heads/${name}`);
    if (!ref) return c.json({ message: "Not Found" }, 404);

    const protections = await deps.store.repo(loaded.key).protections.list();
    return sendJson(c, {
      name,
      commit: {
        sha: ref.objectId,
        url: apiUrl(deps, `/repos/${loaded.key}/commits/${ref.objectId}`),
      },
      protected: protectedRef(protections, ref.name),
    });
  };

  api.get("/repos/:owner/:repo/branches/*", branchHandler);

  api.get("/repos/:owner/:repo/tags", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const { refs } = await deps.enroute.listRefs(loaded.key, ["refs/tags/"]);
    const items = refs
      .filter((ref) => ref.name.startsWith("refs/tags/"))
      .map((ref) => {
        const tag = ref.name.slice("refs/tags/".length);
        return {
          name: tag,
          commit: {
            sha: ref.objectId,
            url: apiUrl(deps, `/repos/${loaded.key}/commits/${ref.objectId}`),
          },
          // 0080: a tag's archive is the tag's own commit, built by Korrekt from the tree.
          zipball_url: apiUrl(deps, `/repos/${loaded.key}/zipball/${encodeURIComponent(tag)}`),
          tarball_url: apiUrl(deps, `/repos/${loaded.key}/tarball/${encodeURIComponent(tag)}`),
          node_id: nodeId("Tag", ref.name),
        };
      });

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  // ── compare ─────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/compare/*", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const rawSpec = restAfterRepoPath(c, "/compare");
    const accept = c.req.header("accept") ?? "";
    const suffix = rawSpec.endsWith(".patch")
      ? "patch"
      : rawSpec.endsWith(".diff")
        ? "diff"
        : undefined;
    const format =
      suffix ??
      (accept.includes("vnd.github") && accept.includes("patch")
        ? "patch"
        : accept.includes("vnd.github") && accept.includes("diff")
          ? "diff"
          : undefined);
    const spec = suffix ? rawSpec.slice(0, -suffix.length - 1) : rawSpec;
    const [baseRef, headRef] = spec.split("...");
    if (!baseRef || !headRef) {
      return c.json({ message: "compare needs base...head" }, 422);
    }

    const base = await resolveRef(deps, loaded.key, baseRef);
    const head = await resolveRef(deps, loaded.key, headRef);
    if (!base || !head) return c.json({ message: "Not Found" }, 404);

    const same = base.sha === head.sha;
    const baseIsAncestor = same
      ? true
      : await deps.enroute.isAncestor(loaded.key, base.sha, head.sha);
    const headIsAncestor = same
      ? true
      : await deps.enroute.isAncestor(loaded.key, head.sha, base.sha);

    const status = same
      ? "identical"
      : baseIsAncestor
        ? "ahead"
        : headIsAncestor
          ? "behind"
          : "diverged";

    const commits: EnrouteCommit[] = [];
    if (!same) {
      let token = "";
      for (let page = 0; page < 3; page++) {
        const result = await deps.enroute.listCommits(loaded.key, head.sha, {
          limit: 100,
          pageToken: token,
        });
        for (const commit of result.commits) {
          if (commit.id === base.sha) break;
          commits.push(commit);
        }
        if (result.commits.some((commit) => commit.id === base.sha)) break;
        token = result.nextPageToken;
        if (!token) break;
      }
    }

    const diff = same
      ? { changes: [], truncated: false }
      : await deps.enroute.diffCommit(loaded.key, head.sha, base.sha);

    const baseCommit = await readCommit(deps, loaded.key, base.sha);
    const headCommit = await readCommit(deps, loaded.key, head.sha);
    const bases = await deps.enroute.findMergeBases(loaded.key, base.sha, head.sha);
    const mergeBase = bases.baseCommitIds[0]
      ? await readCommit(deps, loaded.key, bases.baseCommitIds[0])
      : undefined;

    if (format) {
      const rendered = await renderChanges(deps, loaded.key, diff.changes);
      const body = diffText(rendered.files);
      return sendDiff(
        c,
        format === "patch" && head
          ? patchText(body, {
              sha: head.sha,
              author: headCommit?.author ?? { name: "", email: "" },
              date: headCommit ? commitTimestamp(headCommit) : 0,
              subject: headCommit?.summary ?? `${baseRef}...${headRef}`,
            })
          : body,
      );
    }

    return sendJson(c, {
      url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}`),
      html_url: htmlUrl(deps, `/${loaded.key}/compare/${spec}`),
      permalink_url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}`),
      diff_url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}.diff`),
      patch_url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}.patch`),
      base_commit: baseCommit ? await commitJson(deps, loaded.key, baseCommit) : null,
      merge_base_commit: mergeBase ? await commitJson(deps, loaded.key, mergeBase) : null,
      status,
      ahead_by: commits.length,
      behind_by: headIsAncestor && !same ? 1 : 0,
      total_commits: commits.length,
      commits: await Promise.all(commits.map((commit) => commitJson(deps, loaded.key, commit))),
      files: diff.changes.map((change) => changeJson(deps, loaded.key, change)),
      truncated: diff.truncated,
    });
  });
}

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
async function commitOnBranch(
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

/** `GET /contents` and `GET /contents/*`, which GitHub spells as one resource. */
export function registerContentsRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const handler = async (c: Parameters<typeof loadRepo>[0]) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const path = restAfterRepoPath(c, "/contents");
    const level = await readTreeLevel(deps, loaded.key, c.req.query("ref"), path);
    if (!level) return c.json({ message: "Not Found" }, 404);

    const entry = path === "" ? undefined : level.walk.find((item) => item.path === path);
    const isDirectory =
      path === "" || entry?.kind === "tree" || (!entry && level.entries.length > 0);

    if (entry?.kind === "blob") {
      const object = await deps.enroute.getObject(loaded.key, entry.objectId);
      const raw = c.req.header("accept")?.includes("vnd.github.raw");

      if (raw) {
        // The bytes are in hand, so the type is a fact rather than a guess: a client that
        // asks for a blob should not have to sniff what the server already holds.
        return c.newResponse(Uint8Array.from(object.data), 200, {
          "content-type": mediaTypeFor(path, object.data),
          "content-length": String(object.data.length),
        });
      }

      const name = path.split("/").pop() ?? path;
      return sendJson(c, {
        type: "file",
        encoding: "base64",
        size: object.header.size,
        name,
        path,
        content: object.data.toBase64(),
        sha: entry.objectId,
        url: apiUrl(deps, `/repos/${loaded.key}/contents/${path}`),
        html_url: fileUrl(deps, loaded.key, level.ref, path),
        git_url: apiUrl(deps, `/repos/${loaded.key}/git/blobs/${entry.objectId}`),
        download_url: htmlUrl(
          deps,
          `/${loaded.key}/raw/${level.ref}/${path.split("/").map(encodeURIComponent).join("/")}`,
        ),
        _links: {
          self: apiUrl(deps, `/repos/${loaded.key}/contents/${path}`),
          git: apiUrl(deps, `/repos/${loaded.key}/git/blobs/${entry.objectId}`),
          html: fileUrl(deps, loaded.key, level.ref, path),
        },
      });
    }

    if (!isDirectory) return c.json({ message: "Not Found" }, 404);

    const prefix = path === "" ? "" : `${path}/`;
    const children = level.entries
      .map((item) => {
        const childPath = item.path;
        const name = childPath.slice(prefix.length);
        const type = item.kind === "tree" ? "dir" : "file";
        return {
          type,
          name,
          path: childPath,
          sha: item.objectId,
          // No `size`, for the same reason the tree route has none: Enroute's tree entries
          // carry a path, a kind and an object id, not a byte count. A zero here would be a
          // length nobody measured; a client that needs one reads the blob.
          url: apiUrl(deps, `/repos/${loaded.key}/contents/${childPath}`),
          html_url: fileUrl(deps, loaded.key, level.ref, childPath),
          git_url: apiUrl(
            deps,
            `/repos/${loaded.key}/git/${item.kind === "tree" ? "trees" : "blobs"}/${item.objectId}`,
          ),
          download_url:
            item.kind === "tree"
              ? null
              : htmlUrl(
                  deps,
                  `/${loaded.key}/raw/${level.ref}/${childPath.split("/").map(encodeURIComponent).join("/")}`,
                ),
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));

    const response = sendJson(c, children);
    // GitHub answers a directory as a bare array, so there is nowhere inside it to say that
    // Enroute stopped walking the tree. The header says it without changing the shape a
    // client expects; it is sent only when the listing really is a prefix of the directory.
    if (level.truncated) response.headers.set("x-korrekt-truncated", "true");
    return response;
  };

  const commitBody = (
    key: string,
    commitId: string,
    message: string,
    author: { name: string; email: string },
  ) => ({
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
  });

  /**
   * `PUT /contents/*` — write one file as a commit, GitHub's shape.
   *
   * `previous_path` renames: one commit with a delete and a put, so the history sees a
   * move rather than a file vanishing and another appearing.
   */
  api.put("/repos/:owner/:repo/contents/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const path = restAfterRepoPath(c, "/contents");
    if (!path) return unprocessable(c, "A file path is required.");

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return unprocessable(c, "A commit message is required.");
    const encoded = typeof body.content === "string" ? body.content : "";
    if (!encoded) return unprocessable(c, "content is required, base64 encoded.");

    let content: Uint8Array;
    try {
      // GitHub's own clients wrap base64 at 60 columns; the bytes are the same either way.
      content = Uint8Array.fromBase64(encoded.replace(/\s+/g, ""));
    } catch {
      return unprocessable(c, "content is not valid base64.");
    }

    const previous = typeof body.previous_path === "string" ? body.previous_path.trim() : "";
    const rename = previous !== "" && previous !== path;
    const sha = typeof body.sha === "string" ? body.sha.trim() : "";

    const write = await commitOnBranch(
      deps,
      { key: loaded.key, claims: loaded.claims },
      {
        requestedBranch: typeof body.branch === "string" ? body.branch : undefined,
        message,
        changes: [
          ...(rename ? [{ path: previous, delete: true as const }] : []),
          { path, put: { content } },
        ],
        expectPath: rename ? previous : path,
        expectSha: sha || undefined,
      },
    );
    if (!write.ok) {
      return apiError(c, write.status as never, write.message ?? "The commit was refused.");
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const email = actor.email ?? `${actor.login}@users.noreply.${new URL(deps.publicUrl).hostname}`;
    const author = { name: actor.name || actor.login, email };

    announceCommit(deps, {
      repoKey: loaded.key,
      branch: write.branch!,
      before: write.tip!,
      after: write.commitId!,
      actor,
      message,
    });

    // `CreateCommit` answers the commit and its tree, not the blob it made. The written
    // entry is the sha the next edit has to send, so it is read back rather than guessed.
    const written = (
      await deps.enroute.listTree(loaded.key, write.commitId!).catch(() => undefined)
    )?.entries.find((item) => item.path === path);
    const existed = write.entries?.some((entry) => entry.path === path) ?? false;

    return sendJson(
      c,
      {
        content: {
          name: path.split("/").pop() ?? path,
          path,
          sha: written?.objectId ?? null,
          size: content.length,
          url: apiUrl(deps, `/repos/${loaded.key}/contents/${path}`),
          html_url: fileUrl(deps, loaded.key, write.branch!, path),
          download_url: htmlUrl(
            deps,
            `/${loaded.key}/raw/${write.branch}/${path.split("/").map(encodeURIComponent).join("/")}`,
          ),
        },
        commit: commitBody(loaded.key, write.commitId!, message, author),
      },
      rename || existed ? 200 : 201,
    );
  });

  /** `DELETE /contents/*` — remove one file as a commit, GitHub's shape. */
  api.delete("/repos/:owner/:repo/contents/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const path = restAfterRepoPath(c, "/contents");
    if (!path) return unprocessable(c, "A file path is required.");

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return unprocessable(c, "A commit message is required.");
    const sha = typeof body.sha === "string" ? body.sha.trim() : "";
    if (!sha) {
      return unprocessable(c, "sha is required to delete a file: send the blob you read.");
    }

    const write = await commitOnBranch(
      deps,
      { key: loaded.key, claims: loaded.claims },
      {
        requestedBranch: typeof body.branch === "string" ? body.branch : undefined,
        message,
        changes: [{ path, delete: true }],
        expectPath: path,
        expectSha: sha,
      },
    );
    if (!write.ok) {
      return apiError(c, write.status as never, write.message ?? "The commit was refused.");
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const email = actor.email ?? `${actor.login}@users.noreply.${new URL(deps.publicUrl).hostname}`;
    announceCommit(deps, {
      repoKey: loaded.key,
      branch: write.branch!,
      before: write.tip!,
      after: write.commitId!,
      actor,
      message,
    });
    return sendJson(
      c,
      {
        content: null,
        commit: commitBody(loaded.key, write.commitId!, message, {
          name: actor.name || actor.login,
          email,
        }),
      },
      200,
    );
  });

  /**
   * `POST /contents` — many files in one commit. GitHub's API has no batch form; the web
   * uploader needs one, and one commit for one drop is what a person expects. A path may
   * not appear twice, and the same policy as every other write applies.
   */
  api.post("/repos/:owner/:repo/contents", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) return unprocessable(c, "A commit message is required.");
    const files = Array.isArray(body.files) ? body.files : [];
    if (files.length === 0) return unprocessable(c, "files is required, with at least one.");

    const changes: PathChange[] = [];
    const seen = new Set<string>();
    for (const raw of files) {
      const path = typeof raw?.path === "string" ? raw.path.trim() : "";
      const encoded = typeof raw?.content === "string" ? raw.content : "";
      if (!path || !encoded) {
        return unprocessable(c, "Each file needs a path and base64 content.");
      }
      if (seen.has(path)) {
        return unprocessable(c, `Two files are named ${path}.`);
      }
      seen.add(path);
      let content: Uint8Array;
      try {
        content = Uint8Array.fromBase64(encoded.replace(/\s+/g, ""));
      } catch {
        return unprocessable(c, `content for ${path} is not valid base64.`);
      }
      changes.push({ path, put: { content } });
    }

    const write = await commitOnBranch(
      deps,
      { key: loaded.key, claims: loaded.claims },
      {
        requestedBranch: typeof body.branch === "string" ? body.branch : undefined,
        message,
        changes,
      },
    );
    if (!write.ok) {
      return apiError(c, write.status as never, write.message ?? "The commit was refused.");
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const email = actor.email ?? `${actor.login}@users.noreply.${new URL(deps.publicUrl).hostname}`;
    announceCommit(deps, {
      repoKey: loaded.key,
      branch: write.branch!,
      before: write.tip!,
      after: write.commitId!,
      actor,
      message,
    });
    return sendJson(
      c,
      {
        commit: commitBody(loaded.key, write.commitId!, message, {
          name: actor.name || actor.login,
          email,
        }),
        files: [...seen].map((path) => ({ path })),
      },
      201,
    );
  });

  api.get("/repos/:owner/:repo/contents", handler);
  api.get("/repos/:owner/:repo/contents/*", handler);
}

/** The commit list route is registered here because it shares the serializer. */
export function registerCommitListRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // Kept separate so the repos module does not import this one.
  void api;
  void deps;
}

export { commitJson, numericId, branchName, commitTimestamp };
