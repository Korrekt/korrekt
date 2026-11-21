# 0022 — Notifications are in-app, with opt-in email

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

An in-app notification is a record that can be tested immediately. Email needs an
SMTP story and a delivery guarantee; making it the only channel would block the
feature on both.

## Decision

Every notification is an in-app record. Email is delivered from a queue for
people who opt in, per reason. See [0040](0040-email.md).

## Consequences

- The in-app record is always present, so nothing depends on mail arriving.
- Email being off is a normal configuration, not a degraded state.
- Notifications have read state and are served over REST, so `gh` and scripts can
  list them.
