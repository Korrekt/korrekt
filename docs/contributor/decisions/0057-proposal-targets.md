# 0057 — A proposal may target any branch its author can read

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Restricting proposals to the default branch would break the ordinary case of a
maintenance branch receiving fixes from people outside the team.

## Decision

A proposal pull request may target any branch the contributor can read. Protection
and approval rules of the target branch apply as usual.

## Consequences

- A release branch can receive community fixes without granting write access.
- What a contributor may read is already enforced by the access evaluator, so this
  adds no new permission concept.
- An allowlist of target branches remains possible later if a deployment needs it.
