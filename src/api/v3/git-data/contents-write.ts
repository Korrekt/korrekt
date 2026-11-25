import type { Hono } from "hono";

import type { PathChange } from "../../../enroute/api/commits";
import { announceCommit } from "../commit-events";
import {
  actorFromClaims,
  apiError,
  apiUrl,
  htmlUrl,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { commitBody, commitOnBranch } from "./contents";
import { readJson, restAfterRepoPath } from "./shared";
import { fileUrl } from "./trees";

export function registerContentsWriteRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
        commit: commitBody(deps, loaded.key, write.commitId!, message, author),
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
        commit: commitBody(deps, loaded.key, write.commitId!, message, {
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
        commit: commitBody(deps, loaded.key, write.commitId!, message, {
          name: actor.name || actor.login,
          email,
        }),
        files: [...seen].map((path) => ({ path })),
      },
      201,
    );
  });
}
