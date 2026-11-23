# Signing in

Korrekt has no passwords. There is nothing to store, leak, rotate or reset, and
no "forgot password" page to phish.

An existing account is proved in one of three ways, and an instance may offer any
combination of them. `/login` shows the ones this one has.

| Method         | What it needs                                                                 | Where it is managed     |
| -------------- | ----------------------------------------------------------------------------- | ----------------------- |
| Single sign-on | An OIDC provider the operator configured                                      | At the provider         |
| Emailed code   | A mailbox the instance can send from, plus a verified address on your account | **Settings → Emails**   |
| Passkey        | An authenticator: this device's unlock, a security key, or a synced passkey   | **Settings → Security** |

An account has to exist before any of this works: a single sign-on sign-in creates it,
and there is no local signup yet — an emailed code or a passkey proves an account that is
already there, it does not start one.

## Emailed code

Ask for a code with your address or login, and a single-use code arrives. It
expires quickly, allows a few attempts and no more, and is rate-limited per
account and per address.

The page answers the same way whether or not an account exists. Korrekt will not
tell a stranger which addresses have accounts here.

## Passkeys

A passkey uses the unlock on your device. The private key never leaves the
authenticator, and the credential is bound to this instance's address, so a copy
of it cannot be replayed against another site.

Add one under **Settings → Security**. Name it after the device or key so you can
tell them apart later, and remove any that you no longer have: a lost
authenticator is not a problem while another sign-in method remains.

Removing your last passkey is allowed. If you also lose access to your mailbox,
account recovery is the way back in.

## Recovery

If you cannot use your provider, your passkey or your mailbox, you have two
paths. One is **Recover my account** on the sign-in page: it emails a recovery
code to a verified address on the account. The other is an operator, who can
mint a one-time recovery code for you — ask them, and they will hand it over
through a channel you both trust.

A recovery code gets you in. It does not change anything about your account, so
if you used one because a device was lost, remove that passkey and revoke your
sessions once you are back in.

## Sessions and tokens

Signing in a browser creates a session, listed under **Settings → Sessions** with
the browser and address that created it. **Sign out everywhere** revokes all of
them at once, including the one you are using.

Scripts do not use sessions. They use an [access token](./api.md) from
**Settings → Access tokens**: it is shown once, and it can be revoked
individually. Revoking a token and signing out everywhere are recorded in the
audit log with everything else.
