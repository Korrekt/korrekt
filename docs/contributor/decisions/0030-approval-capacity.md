# 0030 — One approval satisfies one requirement

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A person may be eligible for several requirements. Counting their single approval
toward all of them lets one person satisfy a two-team rule alone, which defeats
the separation the rule exists for.

## Decision

An approval records which requirement it satisfies. Where a reviewer is eligible
for more than one, they choose **"Approving as …"**. One capacity per person per
pull request; switching capacity moves the approval rather than adding a second.

## Consequences

- A frontend lead cannot satisfy both the frontend and the lead requirement
  alone; the second waits for someone else.
- The selector shows only requirements the viewer is eligible for.
- Counting is "distinct people per requirement", unchanged from the old model.
