# 0046 — A CI job receives a short-lived capability

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A long-lived repository token in a CI job is a secret that leaks into build logs,
into caches, and into any pull request that can influence the build. The
credential is the most valuable thing in an untrusted process.

## Decision

Each job receives a capability minted for that job: valid for minutes, bound to
repository, commit, ref, ref-protected state, pipeline and job, with a per-project
policy deciding what it may do — for example jobs on `main` may push to `pages`,
jobs on other refs may not.

CI pushes still pass through `pre_receive` and branch protection.

## Consequences

- Nothing long-lived exists to steal; a leaked capability expires and names one job.
- The per-project policy is the place to express "CI may publish, CI may not
  rewrite main".
- CI is not a policy bypass: a protected branch refuses a CI push like any other.
