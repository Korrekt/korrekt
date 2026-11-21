# 0041 — The forge stores CI results and blocks merges on them

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

"Nobody knows whether this passed" is how a forge becomes decorative. Running
build code inside the forge is a different product with a much worse blast radius.

## Decision

Korrekt stores check runs and commit statuses, decides what they mean for a merge,
and lets any runner report them. A **required check with no result blocks** —
silence is the failure mode a required check exists to prevent. There is exactly
one merge gate, used by REST, GraphQL and the merge queue.

## Consequences

- The gate reads the branch's real tip, not the pull record, so a push the hook
  has not processed cannot merge on an old green build.
- The rollup has two shapes because GitHub has two: `CheckRun` and
  `StatusContext`, latest result per context wins.
- A gate added in one dialect only is the failure this decision exists to prevent;
  the single entry point is where every new condition goes.
