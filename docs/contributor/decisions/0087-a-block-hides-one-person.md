# 0087 — A block is one person hiding another from themselves

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

Forgejo and GitHub both let a person block another. The requirement was stated plainly by
the owner: Korrekt is an internal GitLab replacement for hobbyists and companies, so the
question a block answers is "I do not want this person's work in my feed and I do not want
them following me" — not "remove this person from the project", which is what a group role,
a repository role and the audit log already do.

The two are easy to confuse, and a forge that confuses them is dangerous: a block that
looks like moderation invites people to reach for the wrong tool, and a block that deletes
or hides records from everyone is an unreviewed power with no audit trail behind it.

## Decision

**A block is a private, one-person decision about that person's own reading.**

- One record per pair: `{blocker, blocked, createdAt}` with the id `<blocker>:<blocked>`, so
  blocking twice is the same row and unblocking is a delete of it.
- It does three things, and nothing else:
  1. refuses a follow in either direction — the follower's too, because a one-way block that
     still delivers someone's work to their follower list is not a block;
  2. removes any existing follow between the two, in the same request;
  3. leaves the blocked person's records out of the blocker's timeline feed, and only the
     blocker's: everyone else's view is unchanged, and nothing is deleted.
- **Nobody is told.** The refusal of a follow reads like any other forbidden action, and the
  list of who blocked whom is the blocker's own. A visible block list would turn the feature
  into a social signal, which is the direction that makes blocking worse for the person who
  needs it.
- REST is GitHub's shape: `GET /user/blocks`, `GET/PUT/DELETE /user/blocks/{username}`. A
  page reads `/user/blocked_summary` for the list it draws; the block is available there
  because it is the actor's own view.
- Every block and unblock is audited (`user.block`) in the same write as the row (rule 13),
  with an empty scope: an account action, not a repository one.
- `/settings/blocks` is the list and the form; a profile offers **Block**/**Unblock** beside
  the follow button, and a blocked profile has no follow button, because the follow would be
  refused.

## Consequences

- No migration: blocks are a new kind in the store's generic records table.
- Blocking is _not_ symmetric in its data: it is one row, and it is read from both sides when
  an interaction is decided. That is what makes an unblock a single delete.
- Out of scope by construction: comments and issues by a blocked person stay visible in the
  threads they share (`@`-mentions still notify), and the block does not follow a person into
  a second account. Anything stronger is moderation, and moderation is the group role, the
  repository role and the audit record — not this.
