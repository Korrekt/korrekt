import { Icon } from "../icons";
import { MarkdownEditor } from "../markdown-editor";
import type { RepoSummary } from "../pages";
import type { PaneFailure } from "../panes";
import { ConsoleShell } from "./shell";
import { countedLines, pathHref, TreeRail, type TreeLevel } from "./tree";

/**
 * Markdown is the format with a writing surface (toolbar, Write/Preview). A source file
 * gets the plain textarea: the toolbar's buttons insert Markdown syntax, which is not what
 * a `.ts` file wants.
 */
function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown|mkd)$/i.test(path);
}

/**
 * Editing a file in the console (D10's "apply your policy first"): the tree stays in the
 * rail so a reader can leave without losing the repository, the text is the middle pane,
 * and the commit message sits where the status line would. One form, no scripting: the
 * browser posts the whole file and the server makes one commit.
 */
export function EditFileConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  text: string;
  sha: string;
  levels: TreeLevel[];
  /** The API's refusal, shown above the text so the edit is not lost. */
  error?: string;
  /**
   * The branch forbids direct pushes, so the commit lands on a new branch and opens a
   * pull request. The form says so before the button does anything.
   */
  propose?: boolean;
  /** A file that does not exist yet: the name is free, and there is nothing to delete. */
  newFile?: boolean;
  href: string;
  treeFailure?: PaneFailure;
  partialTree?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const blob = `${base}/blob/${props.ref}/${pathHref(props.path)}`;
  // Cancelling a file that does not exist yet has nothing to go back to but its directory.
  const cancelHref = props.newFile
    ? `${base}/tree/${props.ref}${
        props.path.includes("/") ? `/${pathHref(props.path.replace(/\/[^/]*$/, ""))}` : ""
      }`
    : blob;
  const lines = props.text.split("\n").length;

  return (
    <ConsoleShell
      rail={
        <>
          <TreeRail
            base={base}
            ref={props.ref}
            levels={props.levels}
            current={props.path}
            href={props.href}
            failure={props.treeFailure}
            partial={props.partialTree}
          />
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {props.newFile ? "New file" : `Editing ${props.path}`}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={cancelHref}>
              Cancel
            </a>
          </div>
        </>
      }
      listClass="editor"
      list={
        // The path the page was opened for: the commit message starts as "Update <path>",
        // and a changed name is turned into "Rename <old> to <new>" by console.js. A new
        // file has no old name to rename from. An error page has already replaced the
        // default with the submitted path, so it has no safe original to name.
        <form
          class="editor__form"
          method="post"
          data-rename-from={props.newFile || props.error ? undefined : props.path}
        >
          {props.propose ? <input type="hidden" name="mode" value="propose" /> : null}
          {props.error ? (
            <p class="notice notice--fail editor__error" role="alert">
              <Icon name="x" size={16} />
              <span>{props.error}</span>
              {/* A conflict is resolved by reading the file again; the text above is
              still the reader's, so the way out is one click, not a retype. */}
              <a class="btn btn--sm" href={props.href}>
                Reload
              </a>
            </p>
          ) : null}
          <label class="field editor__path">
            <span class="field__label">File name</span>
            <input
              class="input mono"
              name="path"
              value={props.path}
              required
              placeholder="path/to/file.ext"
            />
          </label>
          {isMarkdownPath(props.path) ? (
            // Markdown is the one format with a writing surface: the framework's editor
            // brings the formatting bar and Write/Preview, previewed by the same server
            // function that renders comments. Everything else is text, and a bold button
            // over a `.ts` file is a tool that cannot do what it says.
            <MarkdownEditor
              id="file-content"
              name="content"
              label={`Contents of ${props.path}`}
              value={props.text}
              rows={20}
            />
          ) : (
            <textarea
              class="editor__text"
              name="content"
              spellcheck={false}
              aria-label={`Contents of ${props.path}`}
            >
              {props.text}
            </textarea>
          )}
          <div class="editor__foot">
            <input type="hidden" name="sha" value={props.sha} />
            <label class="field editor__message">
              <span class="field__label">Commit message</span>
              <input
                class="input"
                name="message"
                value={`${props.newFile ? "Add" : "Update"} ${props.path || "file"}`}
                maxlength={200}
                required
              />
            </label>
            <button class="btn btn--primary" type="submit">
              {props.propose
                ? "Propose changes"
                : props.newFile
                  ? "Commit new file"
                  : "Commit changes"}
            </button>
          </div>
        </form>
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">File</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{lines}</strong> {lines === 1 ? "line" : "lines"} · {props.text.length}{" "}
                bytes
              </p>
              <p class="side-meta">
                <strong>Ref</strong> <code>{props.ref}</code>
              </p>
              <p class="side-meta">
                <strong>Path</strong> <span class="mono">{props.path}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Note</h2>
            <div class="con__sect-body">
              <p class="small muted">
                {props.propose
                  ? `${props.ref} is protected, so the commit goes to a new branch and opens a pull request.`
                  : `The commit is made on ${props.ref} by Korrekt.`}
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={cancelHref}>
                  Cancel
                </a>
                {props.newFile ? null : (
                  <>
                    <a
                      class="btn btn--sm"
                      href={`${base}/raw/${props.ref}/${pathHref(props.path)}`}
                    >
                      Raw
                    </a>
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`${base}/delete/${props.ref}/${pathHref(props.path)}`}
                    >
                      <Icon name="trash" size={15} />
                      Delete file
                    </a>
                  </>
                )}
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.path}</span>
          <span class="sep">|</span>
          <span>
            {countedLines(lines)} · editing {props.ref}
          </span>
          <div class="cluster">
            <span>one commit, no local changes</span>
          </div>
        </>
      }
    />
  );
}
