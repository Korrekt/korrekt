import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";

export function registerRepoRuns(web: Hono, rt: WebRuntime): void {
  const { runsList, startRun, downloadArtifact, showRun } = rt;
  web.get("/:owner/:repo/runs", runsList);

  // `gh` and editor integrations deep-link `/actions`, and the tab already calls this
  // "Actions"; both URLs answer so neither vocabulary is a 404.
  web.get("/:owner/:repo/actions", runsList);

  web.post("/:owner/:repo/runs", startRun);
  web.post("/:owner/:repo/actions", startRun);

  web.get("/:owner/:repo/runs/:number/artifacts/:artifactId", downloadArtifact);
  web.get("/:owner/:repo/actions/:number/artifacts/:artifactId", downloadArtifact);

  web.get("/:owner/:repo/runs/:number", showRun);
  web.get("/:owner/:repo/actions/:number", showRun);
}
