import type { Stage16 } from "./chain";
import { pathHref } from "../console";
import { refPath } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function editorSaveRuntime(rt: Stage16) {
  const {
    apiAnswer,
    apiJson,
    viewer,
    fileActionTarget,
    editRefusal,
    proposeBranch,
    renderEditorError,
  } = rt;
  const saveEditor = async (c: WebContext, mode: "edit" | "new") => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path: original } = await fileActionTarget(c, key, mode);
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();

    const form = await c.req.parseBody();
    const message = String(form.message ?? "").trim();
    const content = String(form.content ?? "");
    const sha = String(form.sha ?? "");
    // The name is editable: changing it on an existing file is a rename, and on a new file
    // it is the only place the name exists.
    const path = String(form.path ?? "").trim() || (mode === "edit" ? original : "");
    const encoded = new TextEncoder().encode(content).toBase64();
    const rename = mode === "edit" && path !== original;

    const rule = await editRefusal(c, key, ref);
    const propose = String(form.mode ?? "") === "propose" || (rule ? !rule.allowDirectPush : false);

    if (!path) {
      return renderEditorError(c, {
        repo,
        ref,
        key,
        path: original,
        text: content,
        sha,
        propose,
        newFile: mode === "new",
        error: "A file name is required.",
        status: 422,
      });
    }
    if (!message) {
      return renderEditorError(c, {
        repo,
        ref,
        key,
        path,
        text: content,
        sha,
        propose,
        newFile: mode === "new",
        error: "A commit message is required.",
        status: 422,
      });
    }

    let branch = ref;
    let refused = "";
    if (propose) {
      const proposed = await proposeBranch(c, { key, ref, login, prefix: "edit" });
      if (proposed.branch) branch = proposed.branch;
      else refused = proposed.message ?? "The new branch could not be created.";
    }

    const answer = refused
      ? { ok: false as const, status: 422, message: refused }
      : await apiAnswer<unknown>(c, `/repos/${key}/contents/${pathHref(path)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message,
            content: encoded,
            // A file that does not exist yet has no blob to name.
            sha: mode === "new" ? "" : sha,
            branch,
            ...(rename ? { previous_path: original } : {}),
          }),
        });
    if (answer.ok) {
      return c.redirect(
        propose
          ? `/${key}/compare/${refPath(ref)}...${refPath(branch)}`
          : `/${key}/blob/${refPath(ref)}/${pathHref(path)}`,
        303,
      );
    }

    // Nothing is lost: the form carries the submitted text and the API's sentence explains
    // exactly which rule refused it.
    return renderEditorError(c, {
      repo,
      ref,
      key,
      path,
      text: content,
      sha,
      propose,
      newFile: mode === "new",
      error: answer.message ?? "The commit was refused.",
      status: answer.status,
    });
  };

  return { saveEditor };
}

export type EditorSaveRuntime = ReturnType<typeof editorSaveRuntime>;
