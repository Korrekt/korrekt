# Configuration

Everything the process reads is an environment variable, read once at startup.
There is no configuration file to drift from it.

Two things are deliberately not variables: the sign-in policy (signup, session
lifetimes, passkeys) and every review rule are rows in the store,
changed through the API and audited. They are settings because changing them is a
mutation someone should be able to see, not a restart.

## The single image

The container reads one required variable, `KORREKT_PUBLIC_URL`, and derives the rest.
`KORREKT_TLS_EMAIL` and `KORREKT_DATA_DIR` are the only other settings that belong to the
container itself; the identity, mail, bucket and retention variables below are passed
through and work as documented.

Everything named `ENROUTE_*` is written by the entrypoint from the configuration it
generates, and the app is given those values rather than the ones in its environment. They
are not an operator surface: setting one does not change what the container runs, and the
hook URL cannot drift from the string the substrate signs
([0116](../contributor/decisions/0116-one-image-is-the-deployment.md)).

## Core

| Variable                 | Meaning                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------- |
| `PORT`                   | the port the app listens on (default `3000`); the proxy terminates TLS in front of it              |
| `KORREKT_BIND`           | the interface the app listens on (default `0.0.0.0`); the single image sets `127.0.0.1`            |
| `KORREKT_PUBLIC_URL`     | the browser-visible URL, used for cookies, clone URLs and every rendered link                      |
| `KORREKT_API_HOST`       | the host `gh` uses for REST and GraphQL (default `api.github.localhost`)                           |
| `KORREKT_STORE_URL`      | rqlite endpoint, e.g. `http://rqlite:4001`                                                         |
| `KORREKT_DATA_DIR`       | the fallback for uploads and logs when no bucket is configured (default `data`)                    |
| `KORREKT_SESSION_SECRET` | key material for the session cookie; unset means browser sign-in is unavailable, tokens still work |
| `KORREKT_TOKEN_SECRET`   | HMAC key for runner tokens and CI job capabilities; unset means no signed credential can be issued |
| `KORREKT_LOG_LEVEL`      | `debug`, `info` (default), `warn` or `error`                                                       |
| `KORREKT_LOG_FORMAT`     | `json` (default) or `text` for a terminal                                                          |

`KORREKT_DATA_DIR` is created on demand and holds uploads and job-log chunks only when no
bucket is configured ([0024](../contributor/decisions/0024-file-storage.md)), which is the
single-node shape: with a bucket, a replica owns no file state and the volume does not have
to be shared. [Operations](./operations.md) says what a backup covers either way.

### Object storage

| Variable                  | Meaning                                                             |
| ------------------------- | ------------------------------------------------------------------- |
| `KORREKT_S3_ENDPOINT`     | the S3 API's base URL, e.g. `https://s3.eu-central-1.amazonaws.com` |
| `KORREKT_S3_BUCKET`       | the bucket Korrekt owns; the app creates it when the policy allows  |
| `KORREKT_S3_REGION`       | the signing region (default `us-east-1`)                            |
| `KORREKT_S3_ACCESS_KEY`   | the access key id                                                   |
| `KORREKT_S3_SECRET_KEY`   | the secret access key                                               |
| `KORREKT_S3_PREFIX`       | optional key prefix inside the bucket, e.g. `korrekt/`              |
| `KORREKT_S3_PATH_STYLE`   | `0` for AWS's virtual-host addressing; the default is path style    |
| `KORREKT_MAX_ASSET_BYTES` | the largest release asset accepted (default 2 GiB)                  |

All four of endpoint, bucket, access key and secret are needed to enable the bucket; a
partial set is refused with a warning and uploads stay on the volume. Downloads are always
served by the app, never by a presigned URL, so a link handed to a browser cannot outlive
the session that was allowed to have it. An asset above 64 MiB is uploaded in parts.

There is no signup or session-lifetime variable. `GET /api/v3/admin/identity`
reports the current policy and `PATCH /api/v3/admin/identity/settings` changes it:
session idle and absolute lifetimes (default 7 and 30 days) and the passkey policy
(user verification required by default, synced passkeys accepted, any authenticator).
An account is created by an identity-provider sign-in or by an administrator
([0079](../contributor/decisions/0079-an-account-is-created-by-an-administrator.md));
there is no self-registration setting.

## Hooks

| Variable              | Meaning                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `ENROUTE_HOOKS_FLAGS` | the flags Compose passes to Enroute; `--enable authorize,visible_refs,pre_receive,post_receive` turns policy on |
| `ENROUTE_HOOKS_URL`   | the endpoint URL Enroute signed; verification uses exactly this string, never the arriving host                 |
| `ENROUTE_HOOK_PUBKEY` | path to the signing key's SPKI PEM (default `/keys/hooks-signing-key.pub.pem`)                                  |
| `ENROUTE_GRPC`        | Enroute's gRPC listener (default `enroute:50051`); never published                                              |
| `KORREKT_GIT_URL`     | Enroute's Git listener as this process reaches it (default `http://enroute:8080`), on the private network       |

An empty `ENROUTE_HOOKS_FLAGS` leaves hooks off: every Git request succeeds and anyone who
can reach the proxy can read or push. Enable `authorize`, `visible_refs`, `pre_receive` and
`post_receive` together — `authorize` alone silently disables branch protection.

The single image enables all four and does not offer the flag; the table describes the
development stack, which leaves the choice to `.env`.

Getting `ENROUTE_HOOKS_URL` wrong does not fail loudly at boot: every hook arrives
signed for a different string and is refused, so every Git request fails with a 401. It must equal the URL in Enroute's configuration, byte for byte.

## Identity providers

| Variable                     | Meaning                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `KORREKT_OIDC_ISSUER`        | the one upstream provider's issuer; empty disables single sign-on                       |
| `KORREKT_OIDC_CLIENT_ID`     | its client id                                                                           |
| `KORREKT_OIDC_CLIENT_SECRET` | its client secret                                                                       |
| `KORREKT_OIDC_GROUPS_CLAIM`  | the claim carrying groups (default `groups`)                                            |
| `KORREKT_OIDC_INTERNAL_URL`  | where discovery, token and keys are fetched when the issuer is not resolvable from here |

These describe the provider in the environment. Further providers are rows, added
under **Admin → Identity** or through the API, each with its own client id and
secret; adding one implies trusting it, and identities link to accounts on a
verified email match.

## Mail

`KORREKT_SMTP_URL` turns outbound mail on, e.g.
`smtp://user:pass@relay.example:587`. Unset means email is off entirely: nothing is
queued and no page offers to turn it on. `KORREKT_MAIL_INTERVAL` is how often the
outbox is drained, in seconds (default `15`; `0` disables the timer). The
development sink (`bun run mail`) listens on loopback and is never exposed.

## CI

| Variable                            | Meaning                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `KORREKT_RUNNER_TOKEN`              | the worker's credential; names exactly one repository                               |
| `KORREKT_RUNNER_REPO`               | that repository; required with a runner token, optional with a person's write token |
| `KORREKT_URL`                       | the instance the worker calls (default `http://github.localhost`)                   |
| `KORREKT_RUNNER_NAME`               | how the worker identifies itself in leases and logs                                 |
| `KORREKT_RUNNER_POLL`               | seconds between leases (default `5`)                                                |
| `KORREKT_RUNNER_KEEP`               | `1` keeps workspace directories after a job, for inspection                         |
| `KORREKT_RUNNER_GIT_URL`            | the Git URL the worker clones from, when it differs from the public one             |
| `KORREKT_OIDC_SIGNING_KEY`          | Ed25519 PKCS#8 PEM that signs job identity tokens                                   |
| `KORREKT_OIDC_SIGNING_KEY_PREVIOUS` | the previous key, still published while tokens it signed are alive                  |
| `KORREKT_OIDC_PROVIDER_ISSUER`      | the issuer third parties trust (default: the public URL)                            |

Rotate the job-identity key by moving the old one to `_PREVIOUS`, deploying,
waiting an hour and then clearing it. Replacing a key in place invalidates every
token minted in the last hour.

Retention is one pass, not a separate daemon:

| Variable                              | Default | What it bounds                                 |
| ------------------------------------- | ------- | ---------------------------------------------- |
| `KORREKT_RETENTION_INTERVAL`          | `3600`  | seconds between passes; `0` disables the timer |
| `KORREKT_RUN_RETENTION_COUNT`         | `100`   | run history kept regardless of age             |
| `KORREKT_RUN_RETENTION_DAYS`          | `30`    | how long a run survives                        |
| `KORREKT_ARTIFACT_RETENTION_DAYS`     | `30`    | how long artifact bytes stay in the bucket     |
| `KORREKT_NOTIFICATION_RETENTION_DAYS` | `90`    | how long a read notification thread stays      |

## Security switches

| Variable                        | Default | Meaning                                                                     |
| ------------------------------- | ------- | --------------------------------------------------------------------------- |
| `KORREKT_WEBHOOK_ALLOW_PRIVATE` | off     | lets webhooks reach loopback and link-local addresses (closes an SSRF hole) |
| `KORREKT_AVATAR_ALLOW_PRIVATE`  | off     | lets provider avatars load from private addresses; development only         |

## Import

`KORREKT_IMPORT_TOKEN` is the source token the import CLI falls back to when
`--token` is omitted. Prefer it to argv on a shared host: a token in argv is
visible in the process list. See [Importing](./import.md).

## Operational and development

| Variable                     | Meaning                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `KORREKT_INSTANCE`           | this replica's name, reported in `/healthz` so an answer says which node gave it    |
| `KORREKT_ALLOW_CORRUPT_TAIL` | recovery only: permits the store to open past a deliberately inspected corrupt tail |
| `KORREKT_INTEGRATION`        | `1` enables the opt-in tests that need real containers                              |
| `KORREKT_LIVE_RELOAD`        | development only: pushes a new build stamp to open pages                            |

## Reality check

A setting that changes security behaviour is validated when it is saved, not when
it is read: an invalid sign-in policy is refused with `422` and the stored policy is
left as it was. The environment is not validated that way — a secret left unset
disables the feature it gates instead of stopping the process, and an unreadable
retention number falls back to its default. Read the startup log if a feature you
expected is not offered.
