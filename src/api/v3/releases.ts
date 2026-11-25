import type { Hono } from "hono";
import { mkdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { config } from "../../config";
import { assetKey } from "../../store/objects";
import type { ReleaseAsset, ReleaseRecord } from "../../store/types";
import { releasePayload } from "../../webhooks/payloads";
import {
  actorFromClaims,
  apiUrl,
  htmlUrl,
  iso,
  loadRepo,
  nodeId,
  numericId,
  paginate,
  pagination,
  resolveRef,
  sendJson,
  setLink,
  unprocessable,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

async function assetJson(deps: ApiDeps, key: string, release: ReleaseRecord, asset: ReleaseAsset) {
  return {
    url: apiUrl(deps, `/repos/${key}/releases/assets/${numericId(asset.id)}`),
    browser_download_url: `${htmlUrl(deps, `/${key}/releases/download/${release.tagName}`)}/${encodeURIComponent(asset.name)}`,
    id: numericId(asset.id),
    node_id: nodeId("ReleaseAsset", asset.id),
    name: asset.name,
    label: "",
    state: "uploaded",
    content_type: asset.contentType,
    size: asset.size,
    download_count: asset.downloadCount,
    created_at: iso(asset.createdAt),
    updated_at: iso(asset.createdAt),
    uploader: await userJson(deps, release.author.login),
  };
}

async function releaseJson(deps: ApiDeps, key: string, release: ReleaseRecord) {
  return {
    url: apiUrl(deps, `/repos/${key}/releases/${numericId(release.id)}`),
    assets_url: apiUrl(deps, `/repos/${key}/releases/${numericId(release.id)}/assets`),
    upload_url: `${apiUrl(deps, `/repos/${key}/releases/${numericId(release.id)}/assets`)}{?name,label}`,
    html_url: htmlUrl(deps, `/${key}/releases/tag/${release.tagName}`),
    id: numericId(release.id),
    node_id: nodeId("Release", release.id),
    author: await userJson(deps, release.author.login),
    tag_name: release.tagName,
    target_commitish: release.target,
    name: release.name || release.tagName,
    draft: release.draft,
    prerelease: release.prerelease,
    created_at: iso(release.createdAt),
    published_at: release.publishedAt ? iso(release.publishedAt) : null,
    assets: await Promise.all(release.assets.map((asset) => assetJson(deps, key, release, asset))),
    tarball_url: null,
    zipball_url: null,
    body: release.body,
  };
}

async function findRelease(
  repo: ReturnType<ApiDeps["store"]["repo"]>,
  id: number,
): Promise<ReleaseRecord | undefined> {
  return (await repo.releases.list()).find((release) => numericId(release.id) === id);
}

/** Also used by the importer, so an imported asset lands on the same path the API serves. */
export function safeName(name: string): string {
  return name.replace(/[\\/]/g, "_").replace(/^\.+/, "_");
}

export function registerReleaseRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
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

  api.post("/repos/:owner/:repo/releases/:id/assets", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const release = await findRelease(repo, Number(c.req.param("id")));
    if (!release) return c.json({ message: "Not Found" }, 404);

    const name = safeName(c.req.query("name") ?? "");
    if (!name) return unprocessable(c, "The name query parameter is required.");

    const declared = Number(c.req.header("content-length") ?? "");
    if (Number.isFinite(declared) && declared > config.maxAssetBytes) {
      return unprocessable(c, `A release asset may be at most ${maxAssetMiB()} MiB.`);
    }

    // An asset is streamed to a temporary file first: the size a client declares is not
    // the size that arrives, and neither is a reason to hold it all in memory.
    const bytes = await receiveToFile(c.req.raw.body, uploadDir(deps));
    try {
      if (bytes.size === 0) return unprocessable(c, "The asset is empty.");
      if (bytes.size > config.maxAssetBytes) {
        return unprocessable(c, `A release asset may be at most ${maxAssetMiB()} MiB.`);
      }
      const assetId = crypto.randomUUID();
      const relative = `${release.id}/${assetId}-${name}`;
      const contentType = c.req.header("content-type") ?? "application/octet-stream";
      await repo.objects.putFile(
        assetKey(loaded.key, release.id, `${assetId}-${name}`),
        bytes.path,
        contentType,
      );

      const asset: ReleaseAsset = {
        id: assetId,
        name,
        size: bytes.size,
        contentType,
        path: relative,
        downloadCount: 0,
        createdAt: deps.now(),
      };
      const updated: ReleaseRecord = {
        ...release,
        assets: [...release.assets, asset],
        version: release.version + 1,
      };
      await repo.releases.put(updated, release.version);
      return sendJson(c, await assetJson(deps, loaded.key, updated, asset), 201);
    } finally {
      unlinkSync(bytes.path);
    }
  });

  api.get("/repos/:owner/:repo/releases/assets/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const id = Number(c.req.param("id"));
    let found: { release: ReleaseRecord; asset: ReleaseAsset } | undefined;

    for (const release of await repo.releases.list()) {
      for (const asset of release.assets) {
        if (numericId(asset.id) === id) found = { release, asset };
      }
    }
    if (!found) return c.json({ message: "Not Found" }, 404);

    const stored = await repo.objects.get(
      assetKey(loaded.key, found.release.id, `${found.asset.id}-${found.asset.name}`),
    );
    if (!stored) return c.json({ message: "Not Found" }, 404);

    const updated: ReleaseRecord = {
      ...found.release,
      assets: found.release.assets.map((asset) =>
        asset.id === found?.asset.id ? { ...asset, downloadCount: asset.downloadCount + 1 } : asset,
      ),
      version: found.release.version + 1,
    };
    try {
      await repo.releases.put(updated, found.release.version);
    } catch {
      // A failed counter update must not withhold the bytes.
    }

    return new Response(stored.body, {
      headers: {
        "content-type": found.asset.contentType,
        "content-disposition": `attachment; filename="${found.asset.name}"`,
        ...(stored.size !== undefined ? { "content-length": String(stored.size) } : {}),
      },
    });
  });

  api.delete("/repos/:owner/:repo/releases/assets/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const id = Number(c.req.param("id"));
    let found: { release: ReleaseRecord; asset: ReleaseAsset } | undefined;

    for (const release of await repo.releases.list()) {
      for (const asset of release.assets) {
        if (numericId(asset.id) === id) found = { release, asset };
      }
    }
    if (!found) return c.json({ message: "Not Found" }, 404);

    await repo.objects.delete(
      assetKey(loaded.key, found.release.id, `${found.asset.id}-${found.asset.name}`),
    );

    const updated: ReleaseRecord = {
      ...found.release,
      assets: found.release.assets.filter((asset) => asset.id !== found?.asset.id),
      version: found.release.version + 1,
    };
    await repo.releases.put(updated, found.release.version);
    return c.body(null, 204);
  });
}

/** The cap, in the unit the refusal names. */
function maxAssetMiB(): number {
  return Math.floor(config.maxAssetBytes / (1024 * 1024));
}

/**
 * Where an asset lands before it is stored: beside the store, on the same volume, so a
 * large upload does not fill a container's temporary directory.
 */
function uploadDir(deps: ApiDeps): string {
  try {
    return join(dirname(deps.store.avatarDir()), "tmp");
  } catch {
    return join(config.dataDir, "tmp");
  }
}

/**
 * Streams a request body to a temporary file, refusing to buffer it.
 *
 * Returns the path and the size that actually arrived. The caller removes the file, in a
 * `finally` that also covers the store failing.
 */
async function receiveToFile(
  body: ReadableStream<Uint8Array> | null,
  dir: string,
): Promise<{ path: string; size: number }> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `asset-${crypto.randomUUID()}`);
  if (body) await Bun.write(path, new Response(body));
  else await Bun.write(path, new Uint8Array());
  return { path, size: Bun.file(path).size };
}
