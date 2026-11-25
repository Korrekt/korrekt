# 0078 — A closing keyword is recorded with the reference

- **Status:** Accepted
- **Date:** 2026-11-25

## Context

`fixes #12` was a link and nothing more: merging left the issue open, and the published
documentation told people to close it by hand. GitHub's closing grammar is the one thing a
migrator notices next to review.

The obvious implementation reads the pull's text at merge time. That is a scan of a body
on a mutation path, and [0071](0071-linked-is-recorded-not-scanned.md) already decided how
references are read here: recorded when the text is written, looked up when a reader needs
them. The reading at merge time costs one indexed query, not a parse.

The other open question was blame: `fixes #12` in a pull says the _merge_ closes the issue.
A comment that says `fixes #12` is a person talking, so only the pull's own title and body
count.

## Decision

1. **The parse records the intent.** `findReferences` marks a reference whose preceding
   text ends with `close/closed/closes`, `fix/fixed/fixes` or
   `resolve/resolved/resolves`, case-insensitively and with an optional colon. A list a
   keyword introduced — `fixes #1, #2 and #3` — marks every reference in it. New column
   `issue_links.closes` (migration 13).
2. **Titles count.** An issue or pull title is parsed together with its body, because
   `Fixes #12` in a title is as deliberate as in the body; the Linked pane gains those
   references too.
3. **The merge closes same-repository issues.** After the merge is durable and the pull is
   marked merged, every open issue the pull's own text named with a keyword is closed, in
   its own audited write (`issue.close`, the merger as actor, the pull named in the
   detail), and its author is notified. A reference to another repository, or to a number
   that is a pull, is left alone: closing elsewhere needs write there, which the merge
   does not have, and a pull is not an issue.
4. **Closing never fails the merge.** The commit exists and the pull is merged; an issue
   that will not close is logged and stays open. Failing the request would claim the merge
   did not happen, which is worse and not reversible.

## Consequences

- `Closes #12` in a pull body closes #12 when the pull merges, over REST, GraphQL and the
  merge queue alike — all three call `mergePullRequest`.
- The race is benign: the issue close is versioned, so two merges naming the same issue
  close it once, and the second reports the conflict and moves on.
- A body written before this migration has no flag; nothing shipped, so the only rows are
  development data, and editing the text records it.
- A keyword in a commit message is not honoured. The squash commit's message is the pull's
  title and body, so the text a reviewer read is the text that closes the issue; scanning
  the branch's commits would honour words nobody reviewed.
