# 0099 — A comment's file is the same ledger, on the comment

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

[0095](./0095-an-attachment-is-stored-like-a-release-asset.md) put a file on an issue and
said what it left out: "a comment's file would need its own row or a `subjectType`; that is
a decision of its own." The chosen tracker subset asks for a file on an issue **or a
comment**, and the half that was deferred is the half people actually use — the screenshot
that explains the sentence, the log that proves the bug.

Two shapes were available, and one of them is already refused:

- **A collection of attachment rows** with a `subjectKind`/`subjectId` pair. That is the
  shape 0095 rejected for the issue, for the same reasons it would fail here: answering
  "this comment's files" becomes a filter over every attachment in the repository, and a
  comment's deletion needs a second write to a table nothing else reads.
- **The same ledger on the comment record.** A comment is a record with an id, a body and a
  lifetime; a list on it is read with it and written with it, and the store already holds it.

## Decision

- **A comment carries the same `Attachment` list an issue does.** No new collection, no
  migration: `CommentRecord.attachments`, written through a compare-and-set on the comment
  (`mutateComment`), audited as `comment.attachment` inside that write (0013).
- **The comment id is the object's prefix**: `<repo>/comments/<commentId>/attachments/<id>-<name>`.
  The id is the store's own, so the key is the same for a comment on an issue and one on a
  pull, and no issue number has to be carried to find the bytes.
- **Routes follow the comment, not the issue**:
  `GET|POST /repos/{owner}/{repo}/issues/comments/{comment}/attachments`,
  `GET|DELETE …/attachments/{id}`. The comment path is registered before the issue's
  `/:number` patterns, the same ordering rule the comment routes already carry.
- **The files arrive with the words.** The console's reply is one multipart form: posting
  it creates the comment, then uploads each chosen file to the comment the POST answered.
  An upload that fails leaves the comment posted and says which file was not attached —
  losing both would be the worse failure.
- **A file alone is not a comment.** The body stays required: a comment with only an
  attachment would be a record nothing can read in a feed, an Atom entry or a search hit.
- **The bytes go with the record.** Deleting a comment deletes its objects; deleting an
  issue deletes its comments' objects as well as its own (0095 left the issue's behind, and
  this decision closes that too, because the same helper now answers both).
- **A review comment is out of scope.** It is a different record with a different lifetime
  (a dismissed review, an edited hunk), and nothing in the chosen subset asks for a file on
  one.

## Consequences

- One shape for every upload that belongs to a conversation: the release asset (0024), the
  issue file (0095) and the comment file are one ledger and one set of arrival checks.
- A comment document carries its files, so the console reads them with the words it already
  reads — no read per comment, and no read at all on an issue that has none.
- The list of issues and the list of comments stay free of the ledger: a page of records is
  not a page of files.
- A reader may list and download a comment's files; uploading and removing need write
  access, like the issue's, and like them it is repository-level — there is still no
  per-object permission (0092).
