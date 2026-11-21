# 0049 — No forks; contributions arrive as proposal branches

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Korrekt is used by hobbyists and companies who want one master repository, not a
fork network. But "no forks" must not mean "only people with write access can
contribute": clone, change, propose is the core of a forge.

The problem was that "can push" and "can contribute" were the same permission.

## Decision

Forks are removed as a product surface. Contributions happen inside the single
repository: a person with read access may push to their own proposal branch and
open a pull request from it to any branch they can read.

## Consequences

- One master repository per project; no fork network, no upstream sync, no
  fork-permission model.
- Contributors keep real commit history — this is Git, not a patch queue.
- `gh`'s fork commands are absent; `gh pr create` from a proposal branch is not.
- Abuse control is required, because proposals create refs
  ([0051](0051-outside-contributions.md), [0053](0053-proposal-quotas.md)).
