/**
 * A file on an issue or on a comment (0095, 0099).
 *
 * The bytes are an object (0024); this is the ledger entry, and it lives on the record that
 * owns it — the issue, or the comment — exactly as a release asset lives on its release.
 * `key` is the object key the bytes were stored under, kept on the row so a download never
 * has to rebuild it.
 */
export interface Attachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
  key: string;
  /** Login of whoever uploaded it. */
  uploader: string;
  createdAt: number;
}
