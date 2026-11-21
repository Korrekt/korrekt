# Configuration

Everything is an environment variable, read once at startup. There is no
configuration file to drift from it.

## Core

| Variable                                                  | Meaning                                                                          |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `KORREKT_BASE_URL`                                        | public URL of the instance, used for links and redirects                         |
| `KORREKT_STORE_URL`                                       | rqlite endpoint, e.g. `http://rqlite:4001`                                       |
| `KORREKT_S3_URL`, `_BUCKET`, `_ACCESS_KEY`, `_SECRET_KEY` | object storage for uploads                                                       |
| `KORREKT_SESSION_SECRET`                                  | signs the session cookie; rotating it signs everyone out                         |
| `KORREKT_HOOKS_KEY_FILE`                                  | path to Enroute's public signing key (development)                               |
| `KORREKT_HOOKS_PUBLIC_KEY`                                | operator-supplied public key (production, required)                              |
| `ENROUTE_HOOKS_URL`                                       | the endpoint URL Enroute signed; verification uses this, never the arriving host |

## Identity

| Variable                            | Meaning                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `KORREKT_SIGNUPS`                   | `closed`, `invite`, or `open`                                           |
| `KORREKT_EMAIL_CODE_TTL`            | lifetime of an email sign-in code (default one hour)                    |
| `KORREKT_SESSION_IDLE`, `_ABSOLUTE` | session lifetimes (default 7 days / 30 days)                            |
| `KORREKT_PASSKEY_POLICY`            | verification required or preferred, synced passkeys, authenticator type |

OIDC providers are rows, not variables: add them in the administration UI or
through the API, including their client id and secret. Adding a provider implies
trusting it, and identities link to accounts on a verified email match.

## Mail

`KORREKT_SMTP_URL` turns outbound mail on. Without it, notifications are in-app
only. The development sink (`bun run mail`) listens on loopback and is never
exposed.

## CI

| Variable               | Meaning                               |
| ---------------------- | ------------------------------------- |
| `KORREKT_RUNNER_TOKEN` | registers a runner with the scheduler |
| `KORREKT_OIDC_KEY`     | signing key for job identity tokens   |

## Reality check

A variable that changes security behaviour — session duration, signup policy,
passkey requirements — is validated at startup. An invalid value stops the
process rather than silently falling back to a default nobody expected.
