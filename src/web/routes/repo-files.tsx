import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { BlameConsolePage } from "../console";
import type { RefJson, RepoJson } from "../runtime/types";

export function registerRepoFiles(web: Hono, rt: WebRuntime): void {
  const {
    apiCall,
    apiJson,
    viewer,
    selfUrl,
    refAndPath,
    readTreePath,
    fileRoute,
    showEditor,
    saveEditor,
    showDeleteFile,
    deleteFile,
    showUpload,
    uploadFiles,
  } = rt;
  web.get("/:owner/:repo/tree/:ref/*", (c) => fileRoute(c, "tree"));
  web.get("/:owner/:repo/blob/:ref/*", (c) => fileRoute(c, "blob"));
  web.get("/:owner/:repo/tree/:ref", (c) => fileRoute(c, "tree"));
  web.get("/:owner/:repo/blob/:ref", (c) => fileRoute(c, "blob"));

  web.get("/:owner/:repo/edit/:ref", (c) => showEditor(c, "edit"));
  web.get("/:owner/:repo/edit/:ref/*", (c) => showEditor(c, "edit"));
  web.post("/:owner/:repo/edit/:ref", (c) => saveEditor(c, "edit"));
  web.post("/:owner/:repo/edit/:ref/*", (c) => saveEditor(c, "edit"));
  web.get("/:owner/:repo/new/:ref", (c) => showEditor(c, "new"));
  web.get("/:owner/:repo/new/:ref/*", (c) => showEditor(c, "new"));
  web.post("/:owner/:repo/new/:ref", (c) => saveEditor(c, "new"));
  web.post("/:owner/:repo/new/:ref/*", (c) => saveEditor(c, "new"));

  web.get("/:owner/:repo/delete/:ref/*", showDeleteFile);
  web.post("/:owner/:repo/delete/:ref/*", deleteFile);

  web.get("/:owner/:repo/upload/:ref", (c) => showUpload(c));
  web.get("/:owner/:repo/upload/:ref/*", (c) => showUpload(c));
  web.post("/:owner/:repo/upload/:ref", uploadFiles);
  web.post("/:owner/:repo/upload/:ref/*", uploadFiles);

  web.get("/:owner/:repo/blame/:ref/*", async (c) => {
    const login = await viewer(c);
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const key = `${owner}/${name}`;
    const { ref, path } = await refAndPath(c, key, "blame");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const blame = await apiJson<{
      lines: Array<{
        line_number: number;
        content: string;
        commit_sha: string;
        commit: { author: { name: string; date: string } };
      }>;
    }>(c, `/repos/${key}/blame/${ref}/${path}`);
    if (!repo || !blame) return c.notFound();
    const { levels, treeFailure, partialTree } = await readTreePath(c, key, ref, path);
    const branchRead = await apiJson<RefJson[]>(c, `/repos/${key}/branches?per_page=100`);
    return c.render(
      <BlameConsolePage
        repo={repo}
        ref={ref}
        path={path}
        lines={blame.lines}
        levels={levels}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        branches={(branchRead ?? []).map((branch) => branch.name)}
      />,
      { title: `Blame ${path}`, viewer: login ? { login } : null, console: true },
    );
  });

  web.get("/:owner/:repo/raw/:ref/*", async (c) => {
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const { ref, path } = await refAndPath(c, `${owner}/${name}`, "raw");

    const response = await apiCall(
      c,
      `/repos/${owner}/${name}/contents/${path}?ref=${encodeURIComponent(ref)}`,
      { headers: { accept: "application/vnd.github.raw" } },
    );

    if (!response.ok) return c.text("Not Found\n", 404);
    return new Response(response.body, {
      status: 200,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/octet-stream",
      },
    });
  });
}
