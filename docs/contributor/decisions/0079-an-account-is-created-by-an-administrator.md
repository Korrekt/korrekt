# 0079 — An account is created by an administrator

- **Status:** Accepted (amends [0003](0003-identity.md) and removes the `accounts.selfRegistration` setting)
- **Date:** 2026-11-25

## Context

An account came into existence only when an identity provider asserted a verified email
([0003](0003-identity.md)). A deployment with no provider — a small team, an air-gapped
install — could not make one at all, so nobody could sign in with a passkey and the
documentation could only point at the IdP. The stored `accounts.selfRegistration` flag
changed nothing: it was validated and read by nothing, which is worse than absent.

[0074](0074-no-credential-by-email.md) rules out two of the obvious answers: there is no
emailed sign-in code and no emailed recovery, so there is no address verification to
build signup on. Open self-registration without one lets anyone claim any unclaimed
login — an impersonation vector on a forge whose whole point is attribution — and would
need an approval queue to be safe.

## Decision

An instance administrator creates the account:

`POST /api/v3/admin/identity/accounts` with `{login, displayName?}` creates the account
if no account or group already holds that name, and returns the first one-time code.
The administrator hands the code over out of band; the person spends it and enrols a
passkey. It is the same code an administrator already mints for somebody who lost a
device, and the same ceremony — one verifier, one expiry, one single-use check.

The admin console's Identity page grows a **Create an account** card in front of the
code form, and shows the code once, in the redirect, because nothing stores it.

`accounts.selfRegistration` is removed from the identity policy. A stored row that still
carries it is ignored, which is what it always did.

## Consequences

- A deployment with no identity provider is usable: the first administrator creates
  accounts, and every later sign-in is a passkey or a code minted by somebody signed in.
- No password exists, and no credential or recovery secret is emailed — [0074](0074-no-credential-by-email.md)
  still holds. An address is not accepted at creation, because nothing here can verify
  one; the person adds and verifies addresses later from a signed-in device.
- Creating an account is audited (`account.create`) with the administrator as the actor.
  The login is lowercased and checked against the same namespace rule the group keys use,
  so an account can never shadow a group.
- There is still no open signup. If a deployment wants one, it is a new decision with an
  approval step or an identity proof, not a flag.
