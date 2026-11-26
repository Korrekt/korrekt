# Signing in

Korrekt has no passwords. There is nothing to store, leak, rotate or reset, and
no "forgot password" page to phish.

An existing account is proved in one of three ways, and an instance may offer any
combination of them. `/login` shows the ones this one has.

| Method         | What it needs                            | Where it is managed |
| -------------- | ---------------------------------------- | ------------------- |
| Single sign-on | An OIDC provider the operator configured | At the provider     |

There is **no LDAP and no SAML**. A directory that speaks only those bridges to OIDC;
this product neither binds to a directory nor accepts SAML assertions.
| Passkey | An authenticator: this device's unlock, a security key, or a synced passkey | **Settings → Security** |
| One-time code | A code minted by a device that is signed in, or by an administrator | The device or the admin |

An account has to exist before any of this works: a single sign-on sign-in creates it, or
an administrator creates it and gives you a one-time code, which you spend once and then
enrol a passkey. There is no self-registration — a passkey or a code proves an account that is already
there, it does not start one.

## One-time codes

Nothing is ever emailed. A mailbox is not a second factor — whoever reads the mail can
take the account — so a code is minted by something that already proved who you are:

- **Your other device.** Signed in on a laptop, open **Settings → Security**, choose
  **Create a sign-in code**, and type the code on the new device. It works once and
  expires in fifteen minutes, and the page shows it once.
- **An administrator.** If you have no device that is signed in, ask an operator. They
  mint a code for your login, hand it over through a channel you both trust, and it is
  good for a day and for one sign-in.

The sign-in page's form takes your login and the code. A wrong code is refused and does
not consume the real one; a code that has been used is dead.

## Passkeys

A passkey uses the unlock on your device. The private key never leaves the
authenticator, and the credential is bound to this instance's address, so a copy
of it cannot be replayed against another site.

Add one under **Settings → Security**. Name it after the device or key so you can
tell them apart later, and remove any that you no longer have: a lost
authenticator is not a problem while another sign-in method remains.

Removing your last passkey is allowed. If you have no other device and no provider,
an administrator's one-time code is the way back in.

## Recovery

There is no "recover my account" button and no recovery email. Recovery is the same
one-time code in a different situation: a code from a device you are still signed in
on, or one an operator mints for you after you have proved who you are by whatever
channel you both trust.

A code gets you in and changes nothing else, so if you used one because a device was
lost, remove that passkey and sign out the other sessions once you are back in.

## Sessions and tokens

Signing in a browser creates a session, listed under **Settings → Sessions** with
the browser and address that created it. **Sign out everywhere** revokes all of
them at once, including the one you are using.

Scripts do not use sessions. They use an [access token](./api.md) from
**Settings → Access tokens**: it is shown once, and it can be revoked
individually. Revoking a token and signing out everywhere are recorded in the
audit log with everything else.

## Blocking someone

**Settings → Blocked people** holds the list of people whose activity you do not see. A
blocked person cannot follow you and you cannot follow them — and any follow that existed
goes with the block — and their work is left out of your timeline. Nobody is told: the list
is yours alone, and a refusal looks like any other refusal.

It is not moderation. Their issues, comments and commits stay where they are and everyone
else still sees them; taking access away from a person is the group or repository role,
which is recorded in the audit log. The **Block** button on a profile is the same action.
