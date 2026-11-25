import type { Hono } from "hono";
import { unlinkSync } from "node:fs";

import { config } from "../../../config";
import { assetKey } from "../../../store/objects";
import type { ReleaseAsset, ReleaseRecord } from "../../../store/types";
import {
  loadRepo,
  numericId,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { assetJson, findRelease, maxAssetMiB, receiveToFile, safeName, uploadDir } from "./shared";

export function registerReleaseAssets(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
