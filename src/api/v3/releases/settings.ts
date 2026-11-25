import type { Hono } from "hono";

import type { ReleaseRecord } from "../../../store/types";
import { releasePayload } from "../../../webhooks/payloads";
import {
  actorFromClaims,
  loadRepo,
  paginate,
  pagination,
  resolveRef,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { findRelease, readJson, releaseJson } from "./shared";

export function registerReleaseSettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/releases", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const showDrafts = c.req.query("draft") === "true";
    const items = (await deps.store.repo(loaded.key).releases.list())
      .filter((release) => showDrafts || !release.draft)
      .sort((left, right) => right.createdAt - left.createdAt);
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(
        paginate(items, page).map((release) => releaseJson(deps, loaded.key, release)),
      ),
    );
  });

  api.post("/repos/:owner/:repo/releases", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    const tagName = typeof body?.tag_name === "string" ? body.tag_name.trim() : "";
    if (!body || !tagName) return unprocessable(c, "tag_name is required.");

    const targetCommitish =
      typeof body.target_commitish === "string" && body.target_commitish
        ? body.target_commitish
        : loaded.meta.defaultBranch;
    const resolved = await resolveRef(deps, loaded.key, targetCommitish);
    if (!resolved) return unprocessable(c, "target_commitish names no ref.");

    const { refs } = await deps.enroute.listRefs(loaded.key, [`refs/tags/${tagName}`]);
    if (!refs.some((ref) => ref.name === `refs/tags/${tagName}`)) {
      const outcomes = await deps.enroute.updateRefs(loaded.key, [
        { refname: `refs/tags/${tagName}`, newObjectId: resolved.sha },
      ]);
      const rejection = outcomes[0]?.rejection;
      if (rejection) {
        return unprocessable(
          c,
          `Could not create the tag: ${rejection.message || rejection.reason}`,
        );
      }
    }

    const repo = deps.store.repo(loaded.key);
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    const draft = body.draft === true;
    const release: ReleaseRecord = {
      id: crypto.randomUUID(),
      version: 1,
      tagName,
      name: typeof body.name === "string" ? body.name : tagName,
      body: typeof body.body === "string" ? body.body : "",
      draft,
      prerelease: body.prerelease === true,
      target: targetCommitish,
      author: actor,
      createdAt: now,
      ...(draft ? {} : { publishedAt: now }),
      assets: [],
    };
    await repo.releases.put(release, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "release",
      action: draft ? "created" : "published",
      actor,
      data: { release: releasePayload(release) },
    });
    return sendJson(c, await releaseJson(deps, loaded.key, release), 201);
  });

  api.get("/repos/:owner/:repo/releases/tags/:tag", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const tag = c.req.param("tag");
    const release = (await deps.store.repo(loaded.key).releases.list()).find(
      (candidate) => candidate.tagName === tag && !candidate.draft,
    );
    if (!release) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await releaseJson(deps, loaded.key, release));
  });

  api.get("/repos/:owner/:repo/releases/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const release = await findRelease(deps.store.repo(loaded.key), Number(c.req.param("id")));
    if (!release) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await releaseJson(deps, loaded.key, release));
  });

  api.patch("/repos/:owner/:repo/releases/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const release = await findRelease(repo, Number(c.req.param("id")));
    const body = await readJson(c);
    if (!release || !body) return c.json({ message: "Not Found" }, 404);

    const draft = typeof body.draft === "boolean" ? body.draft : release.draft;
    const updated: ReleaseRecord = {
      ...release,
      name: typeof body.name === "string" ? body.name : release.name,
      body: typeof body.body === "string" ? body.body : release.body,
      prerelease: typeof body.prerelease === "boolean" ? body.prerelease : release.prerelease,
      draft,
      ...(!draft && !release.publishedAt ? { publishedAt: deps.now() } : {}),
      version: release.version + 1,
    };
    await repo.releases.put(updated, release.version);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "release",
      action:
        !updated.draft && release.publishedAt === undefined
          ? "published"
          : updated.draft && !release.draft
            ? "unpublished"
            : "edited",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
      data: { release: releasePayload(updated) },
    });
    return sendJson(c, await releaseJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/releases/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const release = await findRelease(repo, Number(c.req.param("id")));
    if (!release) return c.json({ message: "Not Found" }, 404);
    await repo.releases.delete(release.id, release.version);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "release",
      action: "deleted",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
      data: { release: releasePayload(release) },
    });
    return c.body(null, 204);
  });
}
