# Administration

Administration is a role, not a separate interface: the same pages and API, with
more permissions.

## People

- An account is created by an identity-provider sign-in, or by an administrator under
  **Admin → Identity → Create an account**
  ([0079](../contributor/decisions/0079-an-account-is-created-by-an-administrator.md)).
  The administrator receives the account's first one-time code and hands it over out of
  band; the person spends it and enrols a passkey. There is no self-registration, no
  password and nothing emailed.
- An account **deletes itself** under **Settings → Delete account**, typing its login to
  confirm. The user row, follows and avatar go; sessions are ended and revoked, so the
  browser stops working. Content stays, attributed to the login it was written under,
  because issue and commit records name a login rather than pointing at the user row.
  The last administrator of a Korrekt-managed group is refused with `409` until someone
  else can administer it. There is no administrator-side deactivation switch: a departed
  person's tokens are revoked individually and their sessions end on sign-out.
- Email is required for every account. The handle is derived from it and can be
  changed; the identity of the account is its id, so citations survive a rename.
- A person who cannot sign in — a lost authenticator, no second device — is given a
  one-time code by an administrator: minted on **Admin → Identity**, shown once, valid
  for a day and for one sign-in. Nothing is sent by email.

## Passkeys

Multiple passkeys per account, each named, each showing when it was created and
when it was last used. The passkey policy — verification required or preferred,
whether synced passkeys are accepted, which authenticator types are allowed — is
an instance setting.

## Identity providers

Providers are added and removed under **Admin → Identity**: name, issuer, client
id and secret, which claim carries groups, whether unmapped groups are kept or
dropped, and whether a first sign-in may create an account. Register
`/auth/oidc/<provider-id>/callback` as the redirect URI with the provider.

Removing a provider stops offering it. It does not unlink the accounts it
created: those keep working through a passkey or a one-time code, which is why a
provider can be replaced without a migration.

That page is also where a one-time code is minted for someone who has lost their
authenticator and has no other device. It is shown once and stored only as a hash, so
read it out before leaving the page. A person who can still sign in on another device
mints their own code under **Settings → Security**.

## Organisations and teams

Organisations and teams are records in the store. Membership is edited here or
through the API; when an OIDC group mapping is configured it is reconciled
automatically.

Each team records whether its membership comes from the store or from an identity
provider. A team fed by a provider refuses roster edits with `409` rather than
pretending to accept them. Roles inside an organisation are GitHub's:
`admin`, `member`.

## Tokens and credentials

A personal access token is an opaque string, and the store keeps only its hash. Its
row carries the label, the scopes, the last use and the expiry, which is what
**Settings → Access tokens** lists; revoking one row revokes one token. The scopes are
enforced on REST, GraphQL and Git (0069), and the same row needs no key rotation to
revoke. There is no "never expires". The plaintext is shown once, at creation, and cannot
be recovered.

A runner credential and a CI job's capability are signed claims instead: they are
minted and spent within minutes, and nothing lists or revokes them individually. A
runner never holds a token that can push to the branch it is building.

## Review policy

Approval rules are repository settings, not a file in the repository:

- a **floor**: a number of approvals every pull request needs;
- a **fallback** rule for paths nothing else matches;
- **path rules** that all apply, broad to specific, each with an approver set, a
  count, and an optional flag.

Rules are validated when saved. An unknown team, a count below one, or a pattern
that can never match is refused, because a rule that cannot be satisfied is worse
than no rule at all.

Approvers may be anyone — including people who cannot merge, such as security
reviewers. Approving never confers write access.

A person eligible for more than one requirement chooses **Approving as …**; one
approval satisfies one requirement, and there is one capacity per person per pull
request. Switch it and the approval moves; it does not count twice.

## Audit

Every mutation writes one audit record in the same transaction as the mutation. If
the record cannot be written, the mutation does not happen. Records are never
rewritten or deleted, and a field whose name looks like a credential is dropped
before storage.

The audit log answers: who did what, to what, from which address, and when.
