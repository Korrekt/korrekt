import type { Stage17 } from "./chain";
import { pathHref } from "../console";
import { ConfirmPage, refPath } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function deleteFileRuntime(rt: Stage17) {
  const {
    apiAnswer,
    apiJson,
    viewer,
    fail,
    fileActionTarget,
    editRefusal,
    treeHref,
    proposeBranch,
  } = rt;
  /** Deleting a file: one commit, one confirmation, never a silent row action. */
  const showDeleteFile = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path } = await fileActionTarget(c, key, "delete");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.push !== true) {
      return fail(c, 403, "You do not have write access to this repository.", {
        title: "Forbidden",
        viewer: { login },
      });
    }
    // The same rule the editor follows: a protected branch does not refuse the work, it
    // moves the commit to a branch and opens a pull request.
    const rule = await editRefusal(c, key, ref);
    const propose = rule ? !rule.allowDirectPush : false;
    const contents = await apiJson<{ type: string; path: string; sha: string }>(
      c,
      `/repos/${key}/contents/${path}?ref=${encodeURIComponent(ref)}`,
    );
    if (!contents || contents.type !== "file") {
      return fail(c, 404, "That file is not there.", {
        title: "Not found",
        viewer: { login },
      });
    }

    const blob = `/${key}/blob/${refPath(ref)}/${pathHref(path)}`;
    return c.render(
      <ConfirmPage
        title={`Delete ${path}`}
        description={
          propose
            ? `This proposes a commit that removes the file from ${ref}.`
            : `This removes the file from ${ref} in one commit.`
        }
        consequence={
          propose ? (
            <>
              <code>{path}</code> is removed on a new branch, and a pull request against {ref} opens
              with that change. {ref} keeps the file until the pull request merges.
            </>
          ) : (
            <>
              <code>{path}</code> is removed from {ref}. Anyone using this branch loses the file at
              its tip.
            </>
          )
        }
        stays={<p>Every earlier commit still holds the file; nothing is rewritten.</p>}
        action={`/${key}/delete/${refPath(ref)}/${pathHref(path)}`}
        submit={propose ? "Propose deletion" : "Delete file"}
        cancelHref={blob}
        cancelLabel="Keep the file"
        fields={[
          ["confirm", "1"],
          ["sha", contents.sha],
          ["message", `Delete ${path}`],
          ["propose", propose ? "1" : "0"],
        ]}
        note={`${contents.sha.slice(0, 7)} on ${ref}${propose ? " · protected branch" : ""}`}
      />,
      { title: `Delete ${path}`, viewer: { login } },
    );
  };

  const deleteFile = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path } = await fileActionTarget(c, key, "delete");
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return fail(c, 422, "Confirm the deletion first. Nothing was deleted.", {
        title: "Delete file",
        viewer: { login },
      });
    }

    const propose = String(form.propose ?? "") === "1";
    let branch = ref;
    let refused = "";
    if (propose) {
      const proposed = await proposeBranch(c, {
        key,
        ref,
        login,
        prefix: "delete",
      });
      if (proposed.branch) branch = proposed.branch;
      else refused = proposed.message ?? "The new branch could not be created.";
    }

    const answer = refused
      ? { ok: false as const, status: 422, message: refused }
      : await apiAnswer<unknown>(c, `/repos/${key}/contents/${pathHref(path)}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            message: String(form.message ?? `Delete ${path}`),
            sha: String(form.sha ?? ""),
            branch,
          }),
        });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "The file could not be deleted.", {
        title: "Delete file",
        viewer: { login },
      });
    }
    if (propose) {
      return c.redirect(`/${key}/compare/${refPath(ref)}...${refPath(branch)}`, 303);
    }
    const parent = path.split("/").slice(0, -1).join("/");
    return c.redirect(treeHref(key, ref, parent), 303);
  };

  return { showDeleteFile, deleteFile };
}

export type DeleteFileRuntime = ReturnType<typeof deleteFileRuntime>;
