import type { Hono } from "hono";

import type { RepositoryMeta } from "../../../store/types";
import {
  actorFromClaims,
  auditRequest,
  loadRepo,
  notFound,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { mirrorJson, parseMirrorInput, parsePushMirrorInput } from "../mirror";
import { readJson } from "./shared";

export function registerRepositoryMirror(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * Pull mirroring (D44).
   *
   * Setting a mirror is a repository setting like branch protection, so it takes the same
   * write check; the fetch itself is an administrative action Korrekt performs, which is why
   * it is audited here and refused at the hook for clients — never something a push triggers.
   */
  api.get("/repos/:owner/:repo/mirror", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const mirror = loaded.meta.mirror;
    if (!mirror) return notFound(c, "This repository is not mirrored.");
    return sendJson(c, mirrorJson(loaded.key, mirror));
  });

  api.put("/repos/:owner/:repo/mirror", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const existing = loaded.meta.mirror;
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const direction = body.direction ?? existing?.direction ?? "pull";
    if (direction !== "pull" && direction !== "push") {
      return unprocessable(c, 'direction must be "pull" or "push".');
    }
    const parsed =
      direction === "push"
        ? await parsePushMirrorInput(
            body,
            existing,
            actor,
            deps.now(),
            deps.webhooks
              ? (plaintext) => deps.webhooks!.sealMirrorCredential(plaintext)
              : undefined,
          )
        : parseMirrorInput(body, existing, actor, deps.now());
    if ("message" in parsed) return unprocessable(c, parsed.message);

    // Run facts describe one upstream, so pointing at a different one drops them: a
    // "last run" against somewhere else would read as current when it is not.
    const keepRun = existing?.upstream === parsed.mirror.upstream ? existing : undefined;
    const stored = await deps.store.repositories.has(loaded.key);
    const meta: RepositoryMeta = {
      ...loaded.meta,
      mirror: {
        ...parsed.mirror,
        ...(keepRun?.lastRun ? { lastRun: keepRun.lastRun } : {}),
        ...(keepRun?.consecutiveFailures !== undefined
          ? { consecutiveFailures: keepRun.consecutiveFailures }
          : {}),
      },
      // Not `updatedAt`: an admin changing where a repository mirrors from is not the
      // repository changing as a project, and it must not reorder "recently updated".
      version: loaded.meta.version + 1,
    };
    await deps.store.repositories.put(meta, stored ? loaded.meta.version : 0);

    await auditRequest(c, deps, {
      action: "mirror.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      // Never the credential itself: the audit log is not a place to keep one.
      detail: {
        upstream: meta.mirror!.upstream,
        direction: meta.mirror!.direction ?? "pull",
        prefixes: meta.mirror!.prefixes.length,
        refs: (meta.mirror!.refs ?? []).length,
        force: meta.mirror!.force === true,
        interval_seconds: meta.mirror!.intervalSeconds,
        credentials:
          meta.mirror!.credentials !== undefined ||
          meta.mirror!.credentialsCiphertext !== undefined,
      },
    });
    return sendJson(c, mirrorJson(loaded.key, meta.mirror!));
  });

  api.delete("/repos/:owner/:repo/mirror", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const existing = loaded.meta.mirror;
    if (!existing) return notFound(c, "This repository is not mirrored.");

    // Destructured away rather than set to undefined: the projection round-trips through
    // JSONL, and an explicit null would come back as a mirror with no upstream.
    const { mirror: _cleared, ...rest } = loaded.meta;
    const stored = await deps.store.repositories.has(loaded.key);
    await deps.store.repositories.put(
      { ...rest, version: loaded.meta.version + 1 },
      stored ? loaded.meta.version : 0,
    );

    await auditRequest(c, deps, {
      action: "mirror.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: { upstream: existing.upstream, cleared: true },
    });
    return c.body(null, 204);
  });
}
