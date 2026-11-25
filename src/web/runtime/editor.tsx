import type { Stage15 } from "./chain";
import { EditFileConsolePage, pathHref } from "../console";
import { isTextBlob, refPath } from "../pages";
import type { RefJson, RepoJson, WebContext } from "./types";

export function editorRuntime(rt: Stage15) {
  const { deps, apiAnswer, apiJson, viewer, selfUrl, fail, refAndPath, readTreePath } = rt;
  /**
   * Editing one file, in the console (D10). The commit is made by Enroute through Korrekt,
   * never by a Git push, so the policy a push would meet is applied here and in the API
   * before `CreateCommit`: write access, and no direct push on a protected branch.
   */
  /** The ref and path a file action names, after `/edit|new|delete|upload/<action>`. */
  const fileActionTarget = (c: WebContext, key: string, action: string) =>
    refAndPath(c, key, action);

  const editRefusal = async (c: WebContext, key: string, ref: string) => {
    const protections = await deps.deps.store.repo(key).protections.list();
    const refname = `refs/heads/${ref}`;
    return protections.find((candidate) =>
      candidate.pattern.endsWith("*")
        ? refname.startsWith(candidate.pattern.slice(0, -1))
        : candidate.pattern === refname,
    );
  };

  const treeHref = (key: string, ref: string, dir: string) =>
    `/${key}/tree/${refPath(ref)}${dir ? `/${pathHref(dir)}` : ""}`;

  /**
   * A proposal is a real branch: created at the tip of the branch that refused the direct
   * commit, written to, then offered as a pull request. Naming it after the person who
   * made it keeps two proposals from colliding without a lock.
   */
  const proposeBranch = async (
    c: WebContext,
    input: { key: string; ref: string; login: string; prefix: string },
  ): Promise<{ branch?: string; message?: string }> => {
    const tip = await apiJson<{ commit: { sha: string } }>(
      c,
      `/repos/${input.key}/branches/${refPath(input.ref)}`,
    );
    if (!tip) return { message: `The tip of ${input.ref} could not be read.` };
    const branches =
      (await apiJson<RefJson[]>(c, `/repos/${input.key}/branches?per_page=100`)) ?? [];
    const taken = new Set(branches.map((entry) => entry.name));
    let name = "";
    for (let attempt = 1; attempt <= 50 && name === ""; attempt += 1) {
      const candidate = `${input.prefix}/${input.login}-${attempt}`;
      if (!taken.has(candidate)) name = candidate;
    }
    if (name === "") name = `${input.prefix}/${input.login}-${Date.now().toString(36)}`;
    const created = await apiAnswer<unknown>(c, `/repos/${input.key}/git/refs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: `refs/heads/${name}`, sha: tip.commit.sha }),
    });
    if (!created.ok) {
      return { message: created.message ?? "The new branch could not be created." };
    }
    return { branch: name };
  };

  const showEditor = async (c: WebContext, mode: "edit" | "new") => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path } = await fileActionTarget(c, key, mode);
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.push !== true) {
      return fail(c, 403, "You do not have write access to this repository.", {
        title: "Forbidden",
        viewer: { login },
      });
    }
    // A protected branch is not a refusal: GitHub's editor offers to put the commit on a
    // new branch and open a pull request, and that is exactly what D10 asks of us — the
    // commit never lands on the protected ref.
    const rule = await editRefusal(c, key, ref);
    const propose = rule ? !rule.allowDirectPush : false;

    let text = "";
    let sha = "";
    let target = path;
    if (mode === "edit") {
      const contents = await apiJson<{
        type: string;
        content: string;
        path: string;
        sha: string;
      }>(c, `/repos/${key}/contents/${path}?ref=${encodeURIComponent(ref)}`);
      if (!contents || contents.type !== "file") {
        return fail(c, 404, "That file is not there.", {
          title: "Not found",
          viewer: { login },
        });
      }

      const bytes = Uint8Array.fromBase64(contents.content);
      // The editor posts text, and the server commits exactly what it receives. A binary
      // file decoded as text and saved would replace its bytes with U+FFFD, so it is
      // refused before the form is drawn instead of after the damage.
      if (bytes.length > 1024 * 1024) {
        return fail(c, 413, "This file is too large to edit in the browser (limit 1 MiB).", {
          title: "Too large",
          viewer: { login },
        });
      }
      if (!isTextBlob(bytes)) {
        return fail(c, 422, "This file is not text, so it cannot be edited as one.", {
          title: "Not editable",
          viewer: { login },
        });
      }
      text = new TextDecoder().decode(bytes);
      sha = contents.sha;
      target = contents.path;
    }

    const { levels, treeFailure, partialTree } = await readTreePath(c, key, ref, target);
    return c.render(
      <EditFileConsolePage
        repo={repo}
        ref={ref}
        path={target}
        text={text}
        sha={sha}
        levels={levels}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        propose={propose}
        newFile={mode === "new"}
      />,
      {
        title: mode === "new" ? "New file" : `Editing ${target}`,
        viewer: { login },
        console: true,
      },
    );
  };

  const renderEditorError = async (
    c: WebContext,
    input: {
      repo: RepoJson;
      ref: string;
      key: string;
      path: string;
      text: string;
      sha: string;
      propose: boolean;
      newFile: boolean;
      error: string;
      status: number;
    },
  ) => {
    const { levels, treeFailure, partialTree } = await readTreePath(
      c,
      input.key,
      input.ref,
      input.path,
    );
    c.status(input.status === 409 ? 409 : 422);
    return c.render(
      <EditFileConsolePage
        repo={input.repo}
        ref={input.ref}
        path={input.path}
        text={input.text}
        sha={input.sha}
        levels={levels}
        href={selfUrl(c)}
        treeFailure={treeFailure}
        partialTree={partialTree}
        propose={input.propose}
        newFile={input.newFile}
        error={input.error}
      />,
      {
        title: input.newFile ? "New file" : `Editing ${input.path}`,
        viewer: null,
        console: true,
      },
    );
  };

  return { fileActionTarget, editRefusal, treeHref, proposeBranch, showEditor, renderEditorError };
}

export type EditorRuntime = ReturnType<typeof editorRuntime>;
