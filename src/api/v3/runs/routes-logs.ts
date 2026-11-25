import type { Hono } from "hono";

import { loadRepo, type ApiDeps, type ApiEnv } from "../helpers";
import { createZip } from "../../../ci/zip";
import { readJobLog } from "../../../ci/logs";

export function registerRunLogRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

  /**
   * `gh run view --log` reads a zip of one text file per job. GitHub redirects to object
   * storage here; answering with the bytes directly is the same thing without the hop.
   */
  api.get("/repos/:owner/:repo/actions/runs/:id/logs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const wanted = c.req.param("id") ?? "";
    const store = repoStore(loaded.key);
    const run = (await store.runs.list()).find(
      (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
    );
    if (!run) return c.json({ message: "Not Found" }, 404);

    const entries: Array<{ name: string; data: Uint8Array }> = [];
    const encoder = new TextEncoder();
    for (const job of (await store.jobs.list()).filter((candidate) => candidate.runId === run.id)) {
      const body = await readJobLog(store, job);

      // `gh run view --log` looks for `<job>/<step number>_<step name>.txt`, one file per
      // step, so the job's log is split on the `$ <command>` headers the worker writes.
      // The worker's own `$ checkout …` section is not a pipeline step, so it joins the
      // preamble and lands in the first step's file.
      const preamble: string[] = [];
      const sections: string[][] = [];
      let firstHeader: string | undefined;
      for (const line of body.split("\n")) {
        // The header itself is the step name, which the file name already carries.
        if (line.startsWith("$ ")) {
          firstHeader ??= line.slice(2);
          sections.push([]);
        } else if (sections.length === 0) preamble.push(line);
        else sections[sections.length - 1]!.push(line);
      }
      const checkout = firstHeader?.startsWith("checkout ") ? sections.shift() : undefined;
      // The checkout line is worth keeping (it names the commit), so it survives as text.
      const head = checkout ? [...preamble, `$ ${firstHeader}`, ...checkout] : preamble;

      const steps = job.steps.length > 0 ? job.steps : [{ run: "run" }];
      const name = `${job.name.replace(/\//g, "")}`;

      steps.forEach((step, index) => {
        const lines = sections[index] ?? [];
        const content = index === 0 ? [...head, ...lines] : lines;
        const label = (step.name ?? step.run).slice(0, 80).replace(/[\n\r]/g, " ");
        entries.push({
          name: `${name}/${index + 1}_${label}.txt`,
          data: encoder.encode(content.join("\n")),
        });
      });
    }

    const zip = createZip(entries, new Date(deps.now() * 1000));
    return c.body(zip.buffer as ArrayBuffer, 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${loaded.key.replace("/", "-")}-${run.number}.zip"`,
    });
  });
}
