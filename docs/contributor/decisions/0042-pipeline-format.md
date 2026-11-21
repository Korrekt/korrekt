# 0042 — Korrekt defines its own pipeline format

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

GitHub Actions is not a YAML schema: it is an expression language, a marketplace of
`uses:` actions, a service-container model, a matrix expander and a cache protocol.
A partial implementation accepts people's workflows and then fails them at step
three, for a reason they cannot diagnose.

## Decision

`.korrekt/ci.yml` is the native pipeline: jobs with an image, steps, `needs`, `env`,
`timeout` and `artifacts`. It is read from the commit being tested, so a run always
describes the pipeline that shipped with the code. `.github/workflows` is not read;
a client may translate or execute it elsewhere.

## Consequences

- Unknown keys are refused by name, so a typo is an error at trigger time rather
  than a silently ignored step.
- `needs` is validated (exists, no cycles) before a run starts.
- Jobs are independent containers with no shared workspace; a pipeline that needs
  an artifact must declare one.
