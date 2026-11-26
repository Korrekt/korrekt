# 0095 — An attachment is stored like a release asset

- **Status:** Accepted
- **Date:** 2026-11-26

## Context

The roadmap owed one upload the bucket already serves: "a file on an issue or a comment,
stored like the other uploads (0024)". Avatars, release assets and run artifacts are
objects (0024) and their rows name the object; an issue could not carry a file at all, so a
reader who needed to show a log or a screenshot had to paste it somewhere else and link it.

Two shapes were possible: a collection of attachment rows, or a list on the issue record.
A collection answers "the files of this issue" with a filter over every attachment in the
repository, and it needs a second write when the issue goes — exactly the scan 0023 and
0071 exist to avoid, for a list that is only ever read with its record.

## Decision

An attachment is a `{id, name, size, contentType, key, uploader, createdAt}` entry in
`IssueRecord.attachments`, stored exactly as `ReleaseRecord.assets` is: the bytes are an
object, the record is the ledger. No new collection and no migration — the list is a field
on a record the store already holds.

- Object key: `<repo>/issues/<number>/attachments/<id>-<name>`, beside `assetKey` and
  `artifactKey`, so a repository's objects keep one shape and a prefix delete still finds
  them.
- `POST /repos/{owner}/{repo}/issues/{number}/attachments?name=…` takes the body as the
  file, streams it to a temporary file and **re-checks the size after it arrives**. A
  declared `Content-Length` is only a cheap early refusal: the length that matters is the
  one the store measured. Empty and over-limit bodies are refused the way a release asset
  is, and nothing is stored.
- The row is written with compare-and-set through `mutateIssue`, and the audit entry
  (`issue.attachment`) is part of that write (0013). A row that cannot be recorded must
  not leave bytes nothing names, so a failed write removes the object it just stored.
- Reads are streamed through the app with the stored content type and a
  `Content-Disposition`, never presigned (0024): a URL that outlives the answer would
  outlive the access that was checked to produce it.
- List rows do not carry the ledger. The issue list is read for every row of a page, and
  every row carrying its files would be a read per row; the console reads the files of the
  record it selected, from `GET …/attachments`.
- `DELETE …/attachments/{id}` removes the row first and the object second: a failed object
  delete leaks bytes the log records, where the reverse order would leave a row whose
  download is broken.

## Consequences

- Any replica serves any attachment; losing a node loses nothing.
- Comments do not carry attachments yet. The ledger is on the issue, so a comment's file
  would need its own row or a `subjectType`; that is a decision of its own.
- The console draws a Files block under the record's facts, with one row per upload and the
  upload form in it. The download link is the console route, which proxies the API.
- A deleted issue leaves its objects behind, as it leaves dependency rows (0082); the
  bucket's prefix delete still cleans a whole repository.
- Backup is unchanged: the object store plus a store snapshot, both off-host.
