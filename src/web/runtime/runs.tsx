import type { Stage11 } from "./chain";
import { canWrite } from "../../api/v3/helpers";
import { ANONYMOUS_CLAIMS } from "../../auth/authenticate";
import { readJobLog } from "../../ci/logs";
import { RunPage, RunsPage } from "../pages";
import type { RunSummary } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function runsRuntime(rt: Stage11) {
  const { deps, apiCall, apiJson, viewer, sessionClaims, accessOf } = rt;
  const runsList = async (c: WebContext) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();

    const runs = (await apiJson<{ runs: RunSummary[] }>(c, `/repos/${key}/runs`))?.runs ?? [];
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;

    return c.render(
      <RunsPage
        repo={repo}
        runs={runs}
        viewer={login}
        canWrite={canWrite(await accessOf(claims), key)}
        flash={
          c.req.query("status") === "queued"
            ? "Pipeline queued. A runner picks it up when it next polls."
            : undefined
        }
      />,
      { title: `${key} runs`, viewer: login ? { login } : null },
    );
  };

  const startRun = async (c: WebContext) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const response = await apiCall(c, `/repos/${key}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
        errors?: string[];
      };
      const detail = body.errors?.length ? `\n${body.errors.join("\n")}` : "";
      return c.text(
        `${body.message ?? "Could not start the pipeline."}${detail}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/${key}/runs?status=queued`, 303);
  };

  const downloadArtifact = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;

    const response = await apiCall(
      c,
      `/repos/${key}/actions/artifacts/${c.req.param("artifactId")}/zip`,
    );
    if (!response.ok) {
      return c.newResponse("That artifact is not available.\n", response.status as never);
    }
    return c.body(await response.arrayBuffer(), 200, {
      "content-type": "application/zip",
      "content-disposition":
        response.headers.get("content-disposition") ?? 'attachment; filename="artifact.zip"',
    });
  };

  const showRun = async (c: WebContext) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const run = await apiJson<RunSummary & { jobs: NonNullable<RunSummary["jobs"]> }>(
      c,
      `/repos/${key}/runs/${c.req.param("number")}`,
    );
    if (!repo || !run) return c.notFound();

    // The log is read straight off the data volume: the API has no streaming endpoint yet,
    // and a tail is what a person looks at first.
    const store = deps.deps.store.repo(key);
    const record = (await store.runs.list()).find((candidate) => candidate.number === run.number);
    let log = "";
    if (record) {
      for (const job of (await store.jobs.list()).filter(
        (candidate) => candidate.runId === record.id,
      )) {
        const body = await readJobLog(store, job);
        if (!body) continue;
        log += `== ${job.name} ==\n${body.slice(-40_000)}\n`;
      }
    }

    interface ArtifactJson {
      id: number;
      name: string;
      size_in_bytes: number;
      expired: boolean;
    }
    const artifacts =
      (
        await apiJson<{ artifacts: ArtifactJson[] }>(
          c,
          `/repos/${key}/actions/runs/${run.number}/artifacts`,
        )
      )?.artifacts ?? [];

    return c.render(
      <RunPage
        repo={repo}
        run={run}
        log={log}
        accent="the runner"
        viewer={login}
        artifacts={artifacts.map((artifact) => ({
          name: artifact.name,
          size: artifact.size_in_bytes,
          href: `/${key}/runs/${run.number}/artifacts/${artifact.id}`,
          expired: artifact.expired,
        }))}
      />,
      { title: `Run #${run.number}`, viewer: login ? { login } : null },
    );
  };

  return { runsList, startRun, downloadArtifact, showRun };
}

export type RunsRuntime = ReturnType<typeof runsRuntime>;
