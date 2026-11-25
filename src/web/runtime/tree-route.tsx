import type { Stage14 } from "./chain";
import { BlobConsolePage, DirectoryConsolePage, pathHref } from "../console";
import { isTextBlob } from "../pages";
import { sniffImage } from "./avatar-image";
import type { BlameRange } from "../console";
import type { RefJson, RepoJson, WebContext } from "./types";

export function treeRouteRuntime(rt: Stage14) {
  const { apiAnswer, apiJson, viewer, selfUrl, fail, refAndPath, readTreePath } = rt;
  const fileRoute = async (c: WebContext, mode: "tree" | "blob") => {
    const login = await viewer(c);
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const key = `${owner}/${name}`;
    const { ref, path } = await refAndPath(c, key, mode);

    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // One walk answers both questions the page has: what the rail draws, and whether the
    // address names a directory or a file. Nothing here has to guess from an array shape.
    const { levels, target, treeFailure, partialTree } = await readTreePath(c, key, ref, path);
    // The rail's branch list is navigation, not the page's subject: a failed read drops the
    // group instead of the page, and the tree pane already names a read it could not make.
    const branchRead = await apiJson<RefJson[]>(c, `/repos/${key}/branches?per_page=100`);
    const branches = (branchRead ?? []).map((branch) => branch.name);

    if (path !== "" && target?.path !== path) {
      // The tree answered without the path in it. A failure further up is not a 404: it is
      // "cannot check", and saying "not found" would be a verdict we did not reach.
      if (treeFailure || partialTree) {
        return fail(c, 500, partialTree ?? treeFailure?.message ?? "The tree could not be read.", {
          title: "Not readable",
          viewer: login ? { login } : null,
        });
      }
      return fail(c, 404, "Path not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const isDirectory = target === undefined || target.type === "dir";

    if (isDirectory) {
      const level = levels[levels.length - 1];
      if (!level) {
        return fail(c, 500, treeFailure?.message ?? "The tree could not be read.", {
          title: "Not readable",
          viewer: login ? { login } : null,
        });
      }
      return c.render(
        <DirectoryConsolePage
          repo={repo}
          ref={ref}
          path={path}
          entries={level.entries}
          levels={levels}
          href={selfUrl(c)}
          treeFailure={treeFailure}
          partialTree={partialTree}
          branches={branches}
          canWrite={repo.permissions?.push === true}
          truncated={level.truncated === true}
        />,
        {
          title: `${repo.full_name}${path ? `/${path}` : ""}`,
          viewer: login ? { login } : null,
          console: true,
        },
      );
    }

    const file = await apiJson<{ type: string; content: string; path: string }>(
      c,
      `/repos/${key}/contents/${pathHref(path)}?ref=${encodeURIComponent(ref)}`,
    );
    if (!file || file.type !== "file") {
      return fail(c, 404, "Path not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }
    const bytes = Uint8Array.fromBase64(file.content);
    // A blob that is not text is shown for what it is rather than decoded into a pane of
    // U+FFFD. Images are recognised by their bytes, not their name; SVG is not one of them
    // because the raw route answers every blob as `application/octet-stream`, so an <img>
    // would be given no type to trust. Anything else stays a download, never a picture.
    const text = isTextBlob(bytes) ? new TextDecoder().decode(bytes) : null;
    const imageType = text === null ? sniffImage(bytes)?.contentType : undefined;
    // The rail (the ref's tree) and the record pane (the blame) are separate reads, so
    // each may fail on its own. The file itself is not: it is what the address names,
    // and a code pane of nothing would be a page-level lie.
    // The blame endpoint answers `{ ranges: [...] }`, and a 4xx (too large, not found)
    // must leave the pane empty rather than fail the page. It is not read at all for a
    // binary blob: blame is the last commit for each *line*, and the API refuses to blame
    // one anyway, so a read would only turn "no lines" into a pane-level failure.
    const blameAnswer =
      text === null
        ? undefined
        : await apiAnswer<{ ranges: BlameRange[] }>(
            c,
            `/repos/${key}/blame/${encodeURIComponent(ref)}/${pathHref(path)}`,
          );
    const blameFailure =
      blameAnswer && !blameAnswer.ok && blameAnswer.status >= 500
        ? { message: blameAnswer.message }
        : undefined;
    const blame = blameAnswer?.ok ? (blameAnswer.data.ranges ?? []) : [];
    return c.render(
      <BlobConsolePage
        repo={repo}
        ref={ref}
        path={path}
        text={text}
        size={bytes.length}
        imageType={imageType}
        levels={levels}
        blame={blame}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        branches={branches}
        blameFailure={blameFailure}
        canWrite={repo.permissions?.push === true}
      />,
      {
        title: `${repo.full_name}/${path}`,
        viewer: login ? { login } : null,
        console: true,
      },
    );
  };

  return { fileRoute };
}

export type TreeRouteRuntime = ReturnType<typeof treeRouteRuntime>;
