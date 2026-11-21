# 0061 — Avatars: generated, from SSO, or uploaded

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Every person and team needs an image. Upload is not always wanted, and an identity
provider often already has one.

## Decision

- **No avatar set** → a deterministic generated avatar (one generator, five
  parameter families chosen by seed). Same handle, same avatar, always.
- **Signed in with SSO and no avatar set** → the provider's avatar is fetched and
  stored.
- **The user may delete their avatar**; the next SSO sign-in refills it.
- **The user may upload one**; the server strips metadata, re-encodes to an opaque
  256×256 JPEG and stores that.

## Consequences

- IdP avatar URLs are fetched server-side, so they get the webhook SSRF guard: no
  loopback or private ranges, bounded size, content type checked, bytes
  re-encoded rather than stored as received.
- An upload can never carry active content or EXIF, because the stored bytes are
  the ones we produced.
- Deleting an avatar is reversible by signing in again, which is why it is not
  labelled "remove permanently".
