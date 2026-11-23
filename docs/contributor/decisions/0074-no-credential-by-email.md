# 0074 — No credential is delivered by email

- **Status:** Accepted (supersedes the emailed-code and development-sign-in parts of [0003](0003-identity.md))
- **Date:** 2026-11-23

## Context

Sign-in offered an emailed code both for the first factor and for recovery, and the
sign-in page carried a development form that made a session from a login and a group
list. Both are password-shaped weaknesses in a product that otherwise has no passwords.

A mailbox is not a second factor. Whoever reads the mail can sign in, and taking over a
mailbox is cheaper than taking over an authenticator or an identity provider. A recovery
code sent to that mailbox inherits the same weakness: the "way back in" is exactly as
strong as the address, which is the thing an attacker most often has.

The development form was worse in a different way: it was a second way past the provider,
on the page that ships, gated by a variable an operator could set by accident. The
development stack already runs a mock OIDC provider, so the form bought nothing.

## Decision

An existing account is proved in exactly three ways, and nothing is ever emailed:

- **Single sign-on** through a provider the operator configured.
- **A passkey** on a device the person holds.
- **A one-time code**, minted by something that has already proved who the person is:
  - a device that is signed in, under **Settings → Security** (15 minutes, one use), or
  - an administrator, under **Admin → Identity** (one day, one use).

The code is sixteen characters in four groups, stored only as a hash, single use, and
handed over out of band. The sign-in page always renders rather than redirecting, and
single sign-on starts only from its own button (`/login?sso=1`), so a passkey and a code
stay reachable on a deployment that also offers a provider.

The development sign-in form is removed, with its variable and route. Tests mint a
session the way `startSession` does instead of reproducing a ceremony they are not
testing.

Email keeps its two non-authentication jobs: notification delivery, and proving an
address for account linking. The `identity_email_codes` table is dropped (migration 0012) because a table nothing can write is worse than no table.

## Consequences

- An account has to be created by a provider; there is no local signup, and a person
  with no provider, no passkey and no second device needs an administrator. That is the
  intended trade: the weakest link is a person the operator knows, not a mailbox.
- Recovery is the same mechanism as a second device, in a more urgent voice. There is no
  "forgot password" page to phish, and no recovery email to intercept.
- An administrator minting a code is an auditable act (`identity.sign_in_code`), and so
  is redeeming one.
- [0003](0003-identity.md) promised both QR approval from a signed-in device and a
  user-generated code. The code is implemented; QR approval is not, and the roadmap lists
  it as still owed.
- A provider sign-in that can create accounts is now the only way an instance gets its
  first account. Installation says so, and the bootstrap path is a token minted inside
  the container.
