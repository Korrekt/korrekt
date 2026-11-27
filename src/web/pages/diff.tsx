import { Icon } from "../icons";
import { DiffThread, threadsAt, type InlineThread } from "./diff-threads";

export type DiffLineKind = "context" | "add" | "del" | "hunk" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  /** Absent on the side that does not have the line: an addition has no old number. */
  oldNumber?: number;
  newNumber?: number;
  content: string;
}

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
  lines: DiffLine[];
}

/**
 * Lines a patch carries before its first hunk that only describe the change (mode, index,
 * rename). They are the `.diffhead`'s business, not rows a reader scrolls past.
 */
const DIFF_HEADER_META =
  /^(index |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/;

/** `@@ -1,2 +1,2 @@`, with the section heading (`@@ … @@ fn name`) allowed after it. */
const DIFF_HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function headerPath(value: string, generated: "a/" | "b/"): string | undefined {
  // git appends a tab and a timestamp to the name; the name itself may contain spaces.
  const name = value.split("\t")[0] ?? "";
  if (name === "/dev/null") return undefined;
  return name.startsWith(generated) ? name.slice(generated.length) : name;
}

/** The path in `diff --git a/x b/x`, for a binary change that has no `---`/`+++` lines. */
function gitHeaderPath(line: string): string | undefined {
  const rest = line.slice("diff --git ".length);
  const at = rest.lastIndexOf(" b/");
  return at === -1 ? undefined : rest.slice(at + 3);
}

function readDiffFile(block: string[]): DiffFile {
  const file: DiffFile = { path: "", additions: 0, deletions: 0, binary: false, lines: [] };
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let oldNumber = 0;
  let newNumber = 0;
  let inHunk = false;

  for (const line of block) {
    const hunk = DIFF_HUNK.exec(line);
    if (hunk) {
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      inHunk = true;
      // The header is text the reader can see in the patch; it just carries no line.
      file.lines.push({ kind: "hunk", content: line });
      continue;
    }

    if (!inHunk) {
      if (line.startsWith("--- ")) {
        oldPath = headerPath(line.slice(4), "a/");
        continue;
      }
      if (line.startsWith("+++ ")) {
        newPath = headerPath(line.slice(4), "b/");
        continue;
      }
      if (line.startsWith("diff --git ")) continue;
      if (line.startsWith("Binary files ")) {
        // No hunk follows a binary file; this marker is the whole of what can be shown.
        file.binary = true;
        file.lines.push({ kind: "meta", content: line });
        continue;
      }
      if (DIFF_HEADER_META.test(line) || line === "") continue;
      // Something this parser does not model. Printing it is the honest answer: the
      // caller sent it, and a silent drop would be a lie about the diff.
      file.lines.push({ kind: "meta", content: line });
      continue;
    }

    if (line.startsWith("\\")) {
      // `\ No newline at end of file` annotates the line above; it is not a line itself.
      file.lines.push({ kind: "meta", content: line });
    } else if (line.startsWith("+")) {
      file.additions++;
      file.lines.push({ kind: "add", newNumber, content: line.slice(1) });
      newNumber++;
    } else if (line.startsWith("-")) {
      file.deletions++;
      file.lines.push({ kind: "del", oldNumber, content: line.slice(1) });
      oldNumber++;
    } else if (line.startsWith(" ")) {
      file.lines.push({ kind: "context", oldNumber, newNumber, content: line.slice(1) });
      oldNumber++;
      newNumber++;
    } else {
      file.lines.push({ kind: "meta", content: line });
    }
  }

  file.path = newPath ?? oldPath ?? gitHeaderPath(block[0] ?? "") ?? "";
  return file;
}

/**
 * Split a unified patch into files and their lines, for the framework's `.diff` grid.
 *
 * The patch is the one string the API already returned, so this reads it rather than
 * asking for a second representation (D7). Numbers are carried per side because a removed
 * line has no new number and an added one has no old number — printing either would put
 * a line number beside text that never had it.
 */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const lines = text.split("\n");
  // A patch ends in a newline. The empty string after it is the end of the text, not a
  // line of the file, and must not become a phantom row.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const files: DiffFile[] = [];
  let block: string[] = [];
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (block.length > 0) files.push(readDiffFile(block));
      block = [line];
    } else if (block.length === 0) {
      if (line !== "") block = [line];
    } else {
      block.push(line);
    }
  }
  if (block.length > 0) files.push(readDiffFile(block));
  return files;
}

/**
 * The hunk and line rows of one file: one `.diffline` per line of the patch.
 *
 * A review thread is drawn under the row it names (0100). The row is the anchor's side and
 * number, so a thread on a removed line sits with the removal — under the addition it would
 * point at code the comment never saw.
 */
export function DiffLines(props: { lines: DiffLine[]; threads?: InlineThread[] }) {
  const threads = props.threads ?? [];
  return (
    <div class="diff">
      {props.lines.map((line) => {
        const tone =
          line.kind === "add" ? " diffline--add" : line.kind === "del" ? " diffline--del" : "";
        // A hunk header names the range the rows after it cover, so it is drawn as a band
        // across the diff rather than as a row indented past two empty number columns.
        if (line.kind === "hunk") {
          return (
            <div class="diffhead">
              <code>{line.content}</code>
            </div>
          );
        }
        // A header line is not code; muting it keeps the tint meaning "this line changed".
        const neutral = line.kind === "meta" ? "muted" : undefined;
        // A row carries one number on each side; a thread names a side, and a range ends
        // on its last line (0101). Both rows are asked, and the anchor decides.
        const here = [
          ...threadsAt(threads, { line: line.newNumber, side: "RIGHT" }),
          ...threadsAt(threads, { line: line.oldNumber, side: "LEFT" }),
        ];
        return (
          <>
            <div class={`diffline${tone}`}>
              <span>{line.oldNumber ?? ""}</span>
              <span>{line.newNumber ?? ""}</span>
              <code class={neutral}>{line.content}</code>
            </div>
            {here.map((thread) => (
              <DiffThread thread={thread} />
            ))}
          </>
        );
      })}
    </div>
  );
}

/** One changed file: the head the reader scans for, then its lines. */
export function DiffFileView(props: {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  /** A status word, where the caller has one; the files page records each file's status. */
  status?: string;
  /** What to say when there is nothing to draw — a binary file, or a patch left out. */
  empty?: string;
  /** The review threads anchored to this file's lines (0100). */
  threads?: InlineThread[];
  /** A form for starting a thread, for a writer; absent for everybody else. */
  newThread?: { action: string; path: string; next: string };
}) {
  return (
    <section>
      <div class="diffhead">
        {props.status ? (
          <span class={`status ${props.status}`}>{props.status}</span>
        ) : (
          <Icon name="file" size={14} />
        )}
        <code>{props.path}</code>
        <span class="cluster">
          <span class="diff-add">+{props.additions}</span>{" "}
          <span class="diff-del">−{props.deletions}</span>
        </span>
      </div>
      {props.lines.length > 0 ? (
        <DiffLines lines={props.lines} threads={props.threads} />
      ) : (
        <p class="notice muted">{props.empty ?? "No text change in this file."}</p>
      )}
      {props.newThread ? (
        <details class="diff-new-thread">
          <summary>Comment on a line</summary>
          <form method="post" action={props.newThread.action}>
            <input type="hidden" name="path" value={props.newThread.path} />
            <input type="hidden" name="next" value={props.newThread.next} />
            <div class="cluster">
              <label class="field field--narrow">
                <span class="field__label">Line</span>
                <input class="input input--narrow" type="number" name="line" min="1" required />
              </label>
              <label class="field field--narrow">
                <span class="field__label">Side</span>
                <select class="select select--narrow" name="side">
                  <option value="RIGHT">new</option>
                  <option value="LEFT">old</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span class="field__label">Comment</span>
              <textarea class="input" name="body" rows={3} required></textarea>
            </label>
            <div class="form__actions">
              <button class="btn btn--sm btn--primary" type="submit">
                Comment
              </button>
            </div>
          </form>
        </details>
      ) : null}
    </section>
  );
}

/** Every file in a patch, in patch order. An empty patch is said, not left blank. */
export function DiffView(props: { text?: string; empty?: string; emptyFile?: string }) {
  const files = parseUnifiedDiff(props.text ?? "");
  if (files.length === 0) {
    return (
      <p class="notice muted">
        {props.empty ?? "This diff is empty: nothing changed, or it could not be read."}
      </p>
    );
  }
  return (
    <>
      {files.map((file) => (
        <DiffFileView
          path={file.path}
          additions={file.additions}
          deletions={file.deletions}
          lines={file.lines}
          empty={props.emptyFile}
        />
      ))}
    </>
  );
}
