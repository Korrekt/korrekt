import { Avatar } from "../pages";

/** A file on an issue or a comment, as the API lists it (0095, 0099). */
export interface AttachmentRow {
  id: number;
  name: string;
  size: number;
  content_type: string;
  created_at: string;
  uploader?: { login: string } | null;
}

/** `312 KiB`, not `319488`: the same shape the admin pages use for a stored size. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}

/**
 * The record pane's Files block (0095).
 *
 * One row per upload, with who and when, and the controls beside the list they change.
 * The upload form is a real multipart form, so it works with the script absent like the
 * rest of the console: the only enhancement would be a progress bar, which is not needed
 * to attach a file.
 */
export function AttachmentFacts(props: {
  base: string;
  number: number;
  attachments: AttachmentRow[];
  next: string;
  canWrite?: boolean;
}) {
  const files = `${props.base}/issues/${props.number}/attachments`;
  return (
    <dl class="con__facts">
      <div class="con__fact">
        <dt>Files</dt>
        <dd class="stack stack--tight">
          {props.attachments.length === 0 ? <span class="muted">none</span> : null}
          {props.attachments.map((attachment) => (
            <div class="cluster" style="gap: var(--s2); min-width: 0">
              <a class="mono" href={`${files}/${attachment.id}`}>
                {attachment.name}
              </a>
              <span class="muted">{sizeLabel(attachment.size)}</span>
              <span class="person">
                {attachment.uploader ? (
                  <Avatar login={attachment.uploader.login} size={16} />
                ) : null}
                {attachment.uploader?.login ?? "unknown"}
              </span>
              <time class="muted" datetime={attachment.created_at}>
                {attachment.created_at.slice(0, 10)}
              </time>
              {props.canWrite ? (
                <form
                  method="post"
                  action={`${files}/${attachment.id}/delete`}
                  style="margin-left: auto"
                >
                  <input type="hidden" name="return_to" value={props.next} />
                  <button class="btn btn--sm btn--quiet" type="submit">
                    Remove
                  </button>
                </form>
              ) : null}
            </div>
          ))}
          {props.canWrite ? (
            <form method="post" action={files} enctype="multipart/form-data" class="cluster">
              <input type="hidden" name="return_to" value={props.next} />
              <input class="input" type="file" name="file" required aria-label="Attach a file" />
              <button class="btn btn--sm" type="submit">
                Upload
              </button>
            </form>
          ) : null}
        </dd>
      </div>
    </dl>
  );
}

/** One file on a comment, as its row in the conversation draws it (0099). */
export interface ThreadFile {
  id: number;
  name: string;
  size: number;
  download: string;
  /** The removal, for a writer; a reader gets a download and no control. */
  remove?: { action: string; next: string };
}

/**
 * The files a comment carries, under its words.
 *
 * A comment's files sit in the conversation rather than in the record's Files block,
 * because that is where the sentence that needs them is (0099). One line each: the name, how
 * big it is, and the control beside the file it removes.
 */
export function ThreadFiles(props: { files: ThreadFile[] }) {
  return (
    <div class="cluster" style="gap: var(--s2); flex-wrap: wrap; padding-top: var(--s2)">
      {props.files.map((file) => (
        <span class="cluster" style="gap: var(--s2)">
          <a class="mono" href={file.download}>
            {file.name}
          </a>
          <span class="muted">{sizeLabel(file.size)}</span>
          {file.remove ? (
            <form method="post" action={file.remove.action}>
              <input type="hidden" name="return_to" value={file.remove.next} />
              <button class="btn btn--sm btn--quiet" type="submit">
                Remove
              </button>
            </form>
          ) : null}
        </span>
      ))}
    </div>
  );
}
