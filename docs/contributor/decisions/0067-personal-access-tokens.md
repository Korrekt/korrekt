# 0067 — Personal access tokens are registry rows

- **Status:** Accepted (supersedes the user-token half of [0004](0004-tokens.md); the
  scope-enforcement follow-up is [0069](0069-token-scopes-are-enforced-and-budgets-are-real.md))
- **Date:** 2026-11-23

## Context

0004 decided that access tokens are opaque rows with scopes, an expiry, a last-used
time and per-row revocation. The implementation drifted: the token a person minted on
the Access tokens page was a signed claim in the same format as a runner credential, so
the store held nothing about it. It could not be listed, could not be revoked one at a
time, could not say when it was last used, and rotating `KORREKT_TOKEN_SECRET` signed
everybody out at once.

That was defensible while tokens were a development convenience with a short life. It
is not what a forge's Access tokens page promises, and the page had become a mock of
what the product could not do: the design mock drew an Active tokens table, and
`design/STATUS.md` recorded the gap as a debt.

The trade D4 made — no row, so no read — was the wrong one for personal tokens because
none of the four things people need from a PAT is answerable without one:

- **Listing.** "Which tokens exist, and what are they for?" needs rows.
- **Per-row revoke.** A revocation list keyed by `jti` can do this, but then the token
  still has to be presented to learn its `jti`, and the list grows forever.
- **Last used.** A stateless token cannot know it was used.
- **Secret rotation.** With one HMAC secret, rotating it to respond to one leaked
  credential invalidates every credential.

## Decision

A personal access token is `k1_` followed by 32 random bytes, base64url. The store
keeps a SHA-256 hash of the full token string and a row with its label, subject, login,
groups, scopes, creation, expiry, revocation and last use. The plaintext is returned
once, in the response to the request that created it, and is never stored.

- Verification is a strong read by hash — tokens are in 0007's strong-consistency class,
  because a revocation that a lagging follower has not applied must not authenticate.
- A `k1_` token that has no row, is revoked, or is expired is refused.
- Signed `k1.` claims remain for **machine credentials only**: a runner token (D43) and
  a CI job capability (0046). They are minted and spent in seconds, nothing lists or
  revokes them individually, and verifying one costs an HMAC rather than a round trip to
  the leader.
- A signed claim that is neither is a **legacy user token** and is refused with "this
  token predates the registry; mint a new one". It verified, and that was the problem:
  nothing in the product could list it, attribute it or take it away.
- Last use is recorded at most once per five-minute bucket per token. A write on every
  authenticated request would put a Raft round trip in front of every read (0007), which
  buys nothing a "last used" column can show.
- Rotating `KORREKT_TOKEN_SECRET` no longer revokes a user token, because a user token
  does not use that secret. It still invalidates runner tokens and capabilities, which is
  correct: they are short-lived by construction.

## Consequences

- **Nothing to migrate.** Korrekt has not shipped: the signed user tokens existed only in
  development, so no token held by anyone else changes behaviour. A stale development
  token is refused with a reason that names the fix rather than failing cryptically —
  which is why the message is written for a person, not for an operator running a
  migration.
- Accepting the old tokens silently was the alternative and it is worse in either world:
  it keeps a credential nothing can list, attribute or revoke, which is the debt this
  record pays.
- `scripts/mint-token.ts` writes a registry row, so a token minted from a shell appears
  on the Access tokens page and can be revoked there.
- The OAuth device flow ends in the same registry row, so `gh auth login` produces a
  token that the page can list and revoke.
- Scopes are recorded, displayed and **enforced**; that follow-up is
  [0069](0069-token-scopes-are-enforced-and-budgets-are-real.md). A token is a ceiling
  under the account: it carries the groups it was minted with, and its scope list narrows
  what those groups can do. The Access tokens page now shows a list the server checks.
- A store with no token registry (the JSONL double used by hook-only tests) has nowhere
  to put a row; there the signed path remains the only credential and keeps working.
  Every deployment that serves people has the registry, and there a signed user claim is
  refused.
