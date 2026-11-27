# 0100 — A review thread is a conversation that closes

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The roadmap's GitLab list named the last unimplemented review gap: "resolvable review
threads … Comments reply; the others are not implemented". Korrekt kept line comments as
flat rows with an `inReplyTo` field nothing used, and the console drew every line comment as
an unrelated act. GitLab calls the same thing a discussion and can require that all of them
are resolved before a merge; GitHub calls it a review thread and answers resolution only
through GraphQL, with a REST route for the comment itself.

Three shapes were possible:

- **A thread record** — id, path, resolution, a list of comments. That is a second object to
  permission, delete and keep in step with the comments that make it.
- **A resolved flag on every comment** — resolution would have no single owner, and two rows
  of one thread could disagree.
- **The root comment is the thread**, which is what `inReplyTo` already described. Replies
  name it, the resolution is one field on it, and the thread's existence is the set of
  comments that name it. No new record, no migration.

## Decision

- **A thread is one level: the root comment and the replies that name it.** A reply to a
  reply names the same root, so a thread is a set and never a tree. "Is this resolved" and
  "who resolved it" are two fields on one row.
- **`resolvedAt` and `resolvedBy` are on the root**, set by
  `PATCH /repos/{owner}/{repo}/pulls/comments/{comment}` with `{"resolved": true|false}`.
  Any comment in the thread may be the one named — a client holding the reply's id is
  resolving the conversation — and the write lands on the root, audited as `review.thread`
  in the same transaction (0013).
- **This is a Korrekt extension, named as one.** GitHub's own vocabulary is kept in the
  response (`in_reply_to_id`, `resolved`), and the route exists because GitHub answers
  resolution only through GraphQL; a REST client here can read and write it.
- **A reply is posted to the same route a comment is**, with `in_reply_to`. It inherits the
  thread's anchor — path, line, side — because a reply that named a different line would
  split the conversation it is answering.
- **Resolving is a writer's act.** There is no per-object permission (0092): uploading,
  resolving and reopening need repository write access, and a reader sees the thread, its
  anchor and its state.
- **Resolution is not a gate by itself.** It is a reading aid; whether it also blocks a
  merge is a branch-protection choice, recorded separately
  ([0102](./0102-a-protection-may-require-resolved-threads.md)).

## Drawn at its anchor

A thread is drawn twice, in the two places a reviewer reads it, and both are the same data:

- **In the record pane's conversation**, as one act: anchor, root, replies, resolution. This
  is where the pull is read and answered.
- **In the diff**, under the row the anchor names — `/pull/{n}/files`. A comment that only
  appears in a list is a remark that happens to mention `src/hooks/reasons.ts:9-12`; the
  reader has to go and find the line. Under the row, the anchor is the row above it.
  A thread on the old side sits with the deletion, because the comment saw the removed code;
  a range is filed under its last line, which is GitHub's rule too.

The two renderings are separate components (`thread.tsx` in the console,
`pages/diff-threads.tsx` for the diff) only because the console imports `pages` and a page
that imported the console would close the cycle. They use the same classes, so the two
cannot read as two different threads.

A writer may also start a thread from the diff: one disclosure at the foot of each file
names the line and the side, instead of a control on every one of two hundred rows. That is
the same `POST …/pulls/{n}/comments` the API already answers.

## Consequences

- The console draws one act per thread: the anchor, the root's words, its replies one step
  in, a `Resolved` badge with the name of whoever resolved it, and — for a writer — the
  `Resolve`/`Reopen` control and a reply disclosure. A reader gets the same thread without
  the controls.
- A thread whose root was deleted is drawn as its own thread on the anchor it was written
  on: a reply is a comment somebody can still read.
- Nothing new is stored for the thread, so deleting a comment costs nothing extra and a
  rename of the file does not break the thread (the anchor is the path the comment was
  written on, as it was for a single-line comment).
- `GET /repos/{owner}/{repo}/pulls/comments/{comment}` answers one comment, the read
  GitHub has and this API lacked; `gh` and a client can fetch a thread root by id.
