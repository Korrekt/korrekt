import type { Hono } from "hono";

import { apiError, loadRepo, sendJson, unprocessable, type ApiDeps, type ApiEnv } from "../helpers";
import { artifactKey } from "../../../store/objects";
import type { ArtifactRecord } from "../../../store/types";
import { capabilityJobRefusal, runFromParam, running } from "./shared";
import { apiUrl, iso } from "../helpers";

export function registerArtifactRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

  // ── artifacts (D39's `artifacts:` key) ───────────────────────────────────

  const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;
  const MAX_ARTIFACTS_PER_JOB = 20;
  /** How long a build's output is kept. GitHub's free default is 90 days; 30 is honest. */
  const ARTIFACT_RETENTION_DAYS = Number(process.env.KORREKT_ARTIFACT_RETENTION_DAYS ?? "30") || 30;

  /** `gh` decodes ids as integers, so the public id is derived from the stored uuid. */
  const publicArtifactId = (artifact: ArtifactRecord): number =>
    Number.parseInt(
      new Bun.CryptoHasher("sha256").update(artifact.id).digest("hex").slice(0, 8),
      16,
    ) % 2_000_000_000;

  const artifactJson = (deps: ApiDeps, key: string, artifact: ArtifactRecord) => {
    // The URLs must carry the public id, or `gh run download` asks for an id no route has.
    const base = apiUrl(deps, `/repos/${key}/actions/artifacts/${publicArtifactId(artifact)}`);
    return {
      id: publicArtifactId(artifact),
      node_id: artifact.id,
      name: artifact.name,
      size_in_bytes: artifact.sizeBytes,
      expired: artifact.expiredAt !== undefined,
      created_at: iso(artifact.createdAt),
      expires_at: iso(artifact.createdAt + ARTIFACT_RETENTION_DAYS * 24 * 3600),
      updated_at: iso(artifact.createdAt),
      archive_download_url: `${base}/zip`,
      url: base,
      // Korrekt extension: which job produced it.
      job: artifact.jobName,
    };
  };

  const findArtifact = async (
    store: ReturnType<typeof repoStore>,
    wanted: string,
  ): Promise<ArtifactRecord | undefined> => {
    const id = Number(wanted);
    return (await store.artifacts.list()).find((candidate) => publicArtifactId(candidate) === id);
  };

  /** The worker uploads one zip per declared artifact: raw bytes, name in the query. */
  api.post("/repos/:owner/:repo/runner/jobs/:id/artifacts", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = capabilityJobRefusal(c, c.req.param("id") ?? "");
    if (denied) return denied;
    const found = await running(c, deps);
    if (found instanceof Response) return found;

    const name = (c.req.query("name") ?? "").trim().slice(0, 100);
    if (!name) return unprocessable(c, "An artifact needs a name.");
    // Only what the pipeline declared: an artifact nobody asked for is a surprise bill.
    if (!found.job.artifacts.includes(name)) {
      return unprocessable(c, `This job does not declare an artifact named ${name}.`);
    }

    const already = (await found.store.artifacts.list()).filter(
      (artifact) => artifact.jobId === found.job.id,
    );
    if (already.length >= MAX_ARTIFACTS_PER_JOB) {
      return unprocessable(c, `A job may upload at most ${MAX_ARTIFACTS_PER_JOB} artifacts.`);
    }

    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength === 0) return unprocessable(c, "The artifact is empty.");
    if (body.byteLength > MAX_ARTIFACT_BYTES) {
      return unprocessable(
        c,
        `An artifact may be at most ${Math.floor(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB.`,
      );
    }

    const id = crypto.randomUUID();
    const file = `${found.job.id}-${id}.zip`;
    await found.store.objects.put(
      artifactKey(loaded.key, found.job.runId, file),
      body,
      "application/zip",
    );

    await found.store.artifacts.put(
      {
        id,
        version: 1,
        repo: loaded.key,
        runId: found.job.runId,
        runNumber: found.job.runNumber,
        jobId: found.job.id,
        jobName: found.job.name,
        name,
        sizeBytes: body.byteLength,
        file,
        createdAt: deps.now(),
      },
      0,
    );
    return sendJson(c, { name, size_in_bytes: body.byteLength }, 201);
  });

  api.get("/repos/:owner/:repo/actions/runs/:id/artifacts", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const store = repoStore(loaded.key);
    const run = await runFromParam(store, c.req.param("id") ?? "");
    if (!run) return c.json({ message: "Not Found" }, 404);

    const artifacts = (await store.artifacts.list())
      .filter((artifact) => artifact.runId === run.id)
      .sort((left, right) => left.name.localeCompare(right.name));
    return sendJson(c, {
      total_count: artifacts.length,
      artifacts: artifacts.map((artifact) => artifactJson(deps, loaded.key, artifact)),
    });
  });

  api.get("/repos/:owner/:repo/actions/artifacts/:artifact_id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const artifact = await findArtifact(repoStore(loaded.key), c.req.param("artifact_id") ?? "");
    if (!artifact) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, artifactJson(deps, loaded.key, artifact));
  });

  /** `gh run download` asks for a format; only zip exists, so anything else is refused. */
  api.get("/repos/:owner/:repo/actions/artifacts/:artifact_id/:format", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    if (c.req.param("format") !== "zip") {
      return apiError(c, 415, "Only the zip format is available.");
    }

    const store = repoStore(loaded.key);
    const artifact = await findArtifact(store, c.req.param("artifact_id") ?? "");
    if (!artifact) return c.json({ message: "Not Found" }, 404);

    const object = await store.objects.get(artifactKey(loaded.key, artifact.runId, artifact.file));
    if (!object) return apiError(c, 410, "This artifact has expired.");
    return c.body(object.body, 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${artifact.name}.zip"`,
      ...(object.size !== undefined ? { "content-length": String(object.size) } : {}),
    });
  });
}
