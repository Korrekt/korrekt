import { logChunkKey } from "../store/objects";
import type { JobRecord, RepoStore } from "../store/types";

/**
 * A job's log, in order (0079's upload path; 0024's object store).
 *
 * The worker streams chunks, and each lands as its own object: an append is one small
 * PUT, never a read-modify-write of the whole log, and no replica keeps the file. The
 * record counts the chunks, which is what makes a read a bounded loop.
 */
export const MAX_LOG_BYTES = 4 * 1024 * 1024;

export async function readJobLog(repo: RepoStore, job: JobRecord): Promise<string> {
  const chunks = job.logChunks ?? 0;
  if (chunks === 0) {
    // A job written before the chunks keeps one file beside the run on the volume.
    const file = Bun.file(`${repo.runDir(job.runId)}/${job.id}.log`);
    return (await file.exists()) ? await file.text() : "";
  }

  let text = "";
  for (let sequence = 0; sequence < chunks; sequence++) {
    const object = await repo.objects.get(logChunkKey(repo.key, job.runId, job.id, sequence));
    if (object) text += await new Response(object.body).text();
  }
  return text;
}
