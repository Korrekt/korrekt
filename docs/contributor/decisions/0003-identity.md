# 0003 — Identity: user rows, and zero or more upstream providers

- **Status:** Accepted (replaces "one upstream IdP, no user tables"); the emailed-code and
  development-sign-in parts are superseded by [0074](0074-no-credential-by-email.md)
- **Date:** 2026-11-21

## Context

The earlier design made identity a function of the identity provider's claims:
no user table, one provider, access computed per request. That makes the product
unusable without an IdP, impossible to administer, and unable to list members.

## Decision

Korrekt stores users. Sign-in is configurable and passwordless:

- **No passwords.** The accepted methods are SSO, passkeys and email codes.
- **Zero, one, or many OIDC providers**, each a row with its client secret.
- **Email is required** for every account; the handle is derived from it and is
  editable.
- Adding a provider implies trusting it. An identity auto-links to an existing
  account on a **verified email** match.
- Sessions are **rows** in the store; the cookie carries an opaque session id.
- **Many named passkeys** per account, showing creation and last use.
- An email sign-in code is valid for **one hour**, single use, and rate-limited
  per account and per address.
- Signing in on a second device supports **both** QR approval from a signed-in
  device and a user-generated single-use code.
- Passkey policy is an admin setting: verification required or preferred,
  synced passkeys allowed, authenticator type.
- Accounts are **deactivated, never deleted**; their content stays attributed.
- Session durations are admin settings; the default is **7 days idle, 30 days
  absolute**.
- Recovery is **email code first**, and an admin-minted single-use code when
  email is also lost.
- Self-registration, SSO auto-provisioning, and OIDC-derived organisation and
  team membership are each settings.

## Consequences

- The store is the authority for who exists and who is signed in. Claims are an
  input, not the answer.
- Client secrets sit in the store as-is. The store is already privileged: it
  holds session ids and tokens, so encrypting one column would not change the
  threat model.
- Losing every administrator requires out-of-band recovery; the deployment can
  mint a recovery code from the host, which is why that path is documented.
