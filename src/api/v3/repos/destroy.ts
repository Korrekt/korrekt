import type { Hono } from "hono";

import { log } from "../../../lib/logger";
import { removeAvatar } from "../../../store/avatars";
import { visibilityOf } from "../../../store/types";
import { removeRepositoryDirectory } from "../../../store/store";
import { actorFromClaims, deleteWithAudit, loadRepo, type ApiDeps, type ApiEnv } from "../helpers";

export function registerRepositoryDeletion(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.delete("/repos/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "repository",
      action: "deleted",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
    });
    await deps.enroute.deleteRepository(loaded.key);
    if (await deps.store.repositories.has(loaded.key)) {
      // The record leaves with its own deletion in one write (0038), so a repository
      // cannot disappear without the log saying who removed it.
      await deleteWithAudit(c, deps, deps.store.repositories, loaded.key, loaded.meta.version, {
        action: "repo.delete",
        claims: loaded.claims,
        scope: loaded.key,
        target: loaded.key,
        detail: { visibility: visibilityOf(loaded.meta) },
      });
    }
    // Only after the record is gone: a directory removed while its meta still names the
    // repository would leave a repository that half exists, and the projection would
    // rebuild from logs that are no longer there.
    try {
      removeRepositoryDirectory(deps.store, loaded.key);
    } catch (error) {
      // Every client already sees it as deleted; a leftover directory is housekeeping,
      // and failing the request over it would make `gh repo delete` look broken.
      log.warn("could not remove repository directory", { repo: loaded.key, error });
    }
    try {
      // 0024: the assets and artifacts of a deleted repository are objects, and nothing
      // else refers to them, so the prefix goes too. The disk backend removes the same
      // directory here that the call above just removed; the second is harmless.
      await deps.store.objects.deletePrefix(`${loaded.key}/`);
    } catch (error) {
      log.warn("could not remove repository objects", { repo: loaded.key, error });
    }
    try {
      // 0108: the icon is its own record in the avatars collection, keyed by `owner/name`.
      // Left behind, a repository created later under the same name would inherit a face
      // nobody uploaded for it.
      await removeAvatar(deps.store, loaded.key);
    } catch (error) {
      log.warn("could not remove repository icon", { repo: loaded.key, error });
    }
    deps.registry.noteDeleted(loaded.key);

    return c.body(null, 204);
  });
}
