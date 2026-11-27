# 0105 — A mention notifies the person it names

- **Status:** Accepted
- **Date:** 2026-11-27
- **Related:** [0022](./0022-notifications.md) (notifications), [0087](./0087-a-block-hides-one-person.md)
  (the block), [0098](./0098-the-feed-is-the-repositorys.md) (the console's feed)

## Context

`@login` in a body was a string and nothing more. Search found it — the index holds the
prose — so the roadmap said "a mention is searchable but does not notify", which is the
precise gap between a forge people can leave open all day and one they cannot: GitLab and
GitHub both send a notification, and `NotificationReason` has carried `"mention"` since
the reasons were first written without anything ever emitting it.

The question a decision has to answer is not "should a mention notify" but "what is a
mention", because the obvious answer — every `@word` — is wrong in the ways people
actually write:

- a pasted diff or a fenced block is full of `@scope/package`, `@override`, `@media`;
- an inline code span quotes a command, and `git log --author=@dana` names a git author;
- an email address has an `@` in it and is not a person.

## Decision

- **A mention is `@` plus GitHub's login alphabet** — letters, digits and hyphens, not
  starting or ending with a hyphen — that does not follow another word character.
  `me@example.com` and `git@github.com` are addresses: the `@` has to start the token.
- **Fences and inline code are removed before the search.** A fenced block is opened by
  up to three spaces of indentation and three or more backticks or tildes, and closed by
  at least as many of the same character. What remains is the prose a reader sees, which
  is exactly the text a reader would call a mention.
- **Only a login this forge has a person for is told.** A typo, or a handle someone
  carried over from GitHub, writes no row: a notification the reader cannot open is worse
  than none, because it names a page that is not there.
- **The author is not told about themselves**, and a block hides the mention in either
  direction ([0087](./0087-a-block-hides-one-person.md)). The block is private and
  one-directional, so the rule is the same list: the blocked person is not told what the
  blocker wrote, and neither is the blocker.
- **Every write that carries prose notifies**: an issue's body when it is created, an
  issue's body when an edit changes it, an issue comment, a pull request's body, a review
  (its body together with its inline comments, as one subject), and an inline review
  comment.
- **An edit notifies for the body it now has, only when the body changed.** A status
  change is not a new mention; a re-save that leaves the words alone is not either.
- **Best effort, in the same transaction as nothing.** A mention that cannot be written
  must not fail the comment it was in, which is how every notification already behaves
  ([0022](./0022-notifications.md)).

## Consequences

- `src/policy/mentions.ts` is the only place that decides what a mention is; the routes
  call `notifyMentions` and pass the text they just wrote.
- Deduplication is by person, not by occurrence: `@dana` five times in one body is one
  notification, the same as an assigned issue naming three assignees.
- A review notifies once, not once per inline comment: the subject is the review, so a
  person named in two of its comments is one row.
- Nothing here is a merge gate and nothing reads the notification back. A mention is a
  claim that somebody should read the record; whether they did is not a fact the forge
  keeps, and a gate on it would let a person disable their own merge by not replying.
- The roadmap's notifications row becomes "in-app and email, assignments, review
  requests, state changes and mentions".
