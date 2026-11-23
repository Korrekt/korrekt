# Korrekt documentation

Korrekt is a self-hosted Git forge that presents itself to clients as GitHub
Enterprise Server. `git`, `gh`, and editor integrations work unmodified; the web
interface is our own.

This site is served by the instance you are using. It ships inside the image, so
what you read matches the version you are running.

## Using Korrekt

- [Signing in](./user/signing-in.md) — single sign-on, passkeys, one-time codes, sessions
- [Repositories](./user/repositories.md) — browsing, cloning, branches, history
- [Issues and pull requests](./user/issues-and-pulls.md) — the day-to-day
- [Reviews and approvals](./user/reviews.md) — what a pull request needs, and who can give it
- [Contributing to a project](./user/proposals.md) — without write access, without forking
- [CI](./user/ci.md) — pipelines, checks and what a job may do
- [Notifications](./user/notifications.md) — what you are told about, and where
- [Search](./user/search.md) — qualifiers and what is indexed
- [GitHub CLI](./user/gh-cli.md) — what `gh` can do here, and what it cannot
- [API](./user/api.md) — REST, GraphQL, and the extensions we add

## Running an instance

- [Installation](./admin/installation.md) — the compose stack, storage, TLS, first sign-in
- [Configuration](./admin/configuration.md) — every setting and what it changes
- [Administration](./admin/administration.md) — people, organisations, tokens, providers
- [Importing from Forgejo or GitHub](./admin/import.md) — one-way, resumable, with an author map
- [Review policy](./admin/review-policy.md) — floor, fallback and per-path requirements
- [Operations](./admin/operations.md) — backup, restore, upgrades, logs
- [Security](./admin/security.md) — trust boundaries, secrets, and what we do not defend against

## About these docs

Pages under `user/` and `admin/` are published here. Development material —
architecture, the toolchain, the visual contract, the roadmap and the decision
records — lives in `docs/contributor/` in the repository and is not served.
