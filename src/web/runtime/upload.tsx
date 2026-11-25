import type { Stage18 } from "./chain";
import { Icon } from "../icons";
import { FormPage, refPath } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function uploadRuntime(rt: Stage18) {
  const {
    apiAnswer,
    apiJson,
    viewer,
    selfUrl,
    fail,
    fileActionTarget,
    editRefusal,
    treeHref,
    proposeBranch,
  } = rt;
  /**
   * Enroute's `CreateCommit` accepts 32 MiB per request, so the console states the same
   * number the API enforces. The zone says it before a file is chosen; the check below
   * makes it true.
   */
  const UPLOAD_LIMIT = 32 * 1024 * 1024;

  /** Uploading files: one form, one commit, all files in it. */
  const showUpload = async (c: WebContext, input: { error?: string; status?: number } = {}) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path: dir } = await fileActionTarget(c, key, "upload");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.push !== true) {
      return fail(c, 403, "You do not have write access to this repository.", {
        title: "Forbidden",
        viewer: { login },
      });
    }
    // The same rule as the editor and the delete page: a protected branch receives the
    // work as a proposal rather than a refusal, and the form says so before it is filled.
    const rule = await editRefusal(c, key, ref);
    const propose = rule ? !rule.allowDirectPush : false;
    if (input.error) c.status((input.status ?? 422) as never);
    return c.render(
      <FormPage
        title="Upload files"
        description={
          propose
            ? `They are proposed on a new branch and offered as a pull request against ${ref}.`
            : `They are committed to ${ref} in one commit.`
        }
        actions={
          <a class="btn" href={treeHref(key, ref, dir)}>
            Cancel
          </a>
        }
      >
        {input.error ? (
          <p class="notice notice--fail" role="alert">
            {input.error}
          </p>
        ) : null}
        <form method="post" action={selfUrl(c)} enctype="multipart/form-data" class="form">
          <div class="field">
            <span class="field__label" id="upload-files-label">
              Files
            </span>
            {/* The zone is a label for the input, not a second control: with the script
                absent it still opens the picker, and the form still submits `input.files`. */}
            <div class="upload" data-upload data-upload-limit={UPLOAD_LIMIT}>
              <input
                class="upload__input visually-hidden"
                id="upload-files"
                type="file"
                name="files"
                multiple
                required
                data-upload-input
                aria-labelledby="upload-files-label"
                aria-describedby="upload-files-hint"
              />
              <label class="upload__zone" for="upload-files" data-upload-zone>
                <Icon name="upload" size={24} />
                <span class="upload__lead">
                  Drop files here, or <span class="upload__browse">choose files</span>
                </span>
                <span class="upload__hint" id="upload-files-hint">
                  One commit for the whole selection, up to 32 MiB. A file with an existing name is
                  replaced.
                </span>
              </label>
              {/* Empty on the server: without script there is no count to state, and a
                  count left saying "none" after a native picker choice would be a lie.
                  The script fills this on load and after every change. */}
              <p class="upload__status" data-upload-status aria-live="polite"></p>
              <ul class="upload__list" data-upload-list hidden></ul>
              <p class="notice notice--fail" data-upload-alert role="alert" hidden>
                <Icon name="x" size={20} />
                <span data-upload-alert-text></span>
              </p>
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="upload-message">
              Commit message
            </label>
            <input
              class="input"
              id="upload-message"
              name="message"
              value={`Add files to ${dir || "the repository"}`}
              required
            />
          </div>
          <div class="form__actions">
            <input type="hidden" name="propose" value={propose ? "1" : "0"} />
            <button class="btn btn--primary" type="submit" data-upload-submit>
              {propose ? "Propose files" : "Commit files"}
            </button>
          </div>
        </form>
      </FormPage>,
      { title: "Upload files", viewer: { login } },
    );
  };

  const uploadFiles = async (c: WebContext) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref, path: dir } = await fileActionTarget(c, key, "upload");

    const form = await c.req.parseBody({ all: true });
    const raw = form.files;
    const chosen = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter(
      (value): value is File => value instanceof File && value.size > 0,
    );
    const message = String(form.message ?? "").trim();
    if (chosen.length === 0) {
      return showUpload(c, { error: "Choose at least one file." });
    }
    if (!message) {
      return showUpload(c, { error: "A commit message is required." });
    }

    let total = 0;
    const files: Array<{ path: string; content: string }> = [];
    for (const file of chosen) {
      total += file.size;
      if (total > UPLOAD_LIMIT) {
        return showUpload(c, {
          error: "The selection is larger than the 32 MiB commit limit.",
          status: 413,
        });
      }
      const name = file.name.split("/").pop() ?? file.name;
      files.push({
        path: dir ? `${dir}/${name}` : name,
        content: new Uint8Array(await file.arrayBuffer()).toBase64(),
      });
    }

    let branch = ref;
    if (String(form.propose ?? "") === "1") {
      const proposed = await proposeBranch(c, {
        key,
        ref,
        login,
        prefix: "upload",
      });
      if (!proposed.branch) {
        return showUpload(c, {
          error: proposed.message ?? "The new branch could not be created.",
        });
      }
      branch = proposed.branch;
    }

    const answer = await apiAnswer<unknown>(c, `/repos/${key}/contents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, branch, files }),
    });
    if (answer.ok) {
      if (branch !== ref) {
        return c.redirect(`/${key}/compare/${refPath(ref)}...${refPath(branch)}`, 303);
      }
      return c.redirect(treeHref(key, ref, dir), 303);
    }
    return showUpload(c, {
      error: answer.message ?? "The commit was refused.",
      status: answer.status,
    });
  };

  return { UPLOAD_LIMIT, showUpload, uploadFiles };
}

export type UploadRuntime = ReturnType<typeof uploadRuntime>;
