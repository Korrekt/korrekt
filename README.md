<div align="center">

# Korrekt

**A self-hosted Git forge that `git`, `gh` and your editor already know how to use.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Deploy: one container](https://img.shields.io/badge/deploy-one%20container-brightgreen)](#-quick-start)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-black)](https://bun.sh)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange)](#-where-it-stands)

</div>

_Korrekt_ is Swedish for _correct_. It is a self-hosted Git forge with a GitHub
Enterprise-compatible API that `git`, `gh` and editors talk to unmodified, and a web
interface of its own.

It is also a statement about how software should be built — [that part is in CONTRIBUTING](CONTRIBUTING.md#why-korrekt-exists).

## 🚀 Quick start

One container, one address, nothing else to install and nothing underneath to configure:

```sh
docker run -d --name korrekt -p 80:80 -p 443:443 -v korrekt:/data \
  -e KORREKT_PUBLIC_URL=https://git.example.com \
  ghcr.io/korrekt/korrekt:0.0.261222195031
```

The first start mints one administrator token into the volume:

```sh
docker exec korrekt cat /data/secrets/admin-token
```

Create an account under **Admin → Identity**, mint yourself a token under
**Settings → Access tokens**, then revoke the bootstrap one.

- 🏷️ **Upgrades** are moving the image tag. Tags are `0.0.YYMMDDHHMMSS` in UTC, so the
  newest release is the largest one; there is no `latest`.
- 🔒 **TLS** is automatic for an `https://` address. An `http://` address serves plain
  HTTP for a proxy in front.
- 📖 **Everything else** — the volume, backups, CI runners, an identity provider — is
  in [Installation](docs/admin/installation.md).

> [!WARNING]
> **Korrekt is under development.** The store's schema and the Git storage format are
> not stable, so a later image may refuse a volume an earlier one wrote. Use it on data
> you can lose.

## ✨ What it does

- 🧬 **Git** over HTTPS: clone, push, fetch, tags, branches, protection.
- 🐛 **Issues** with labels, milestones, assignees, filters and references.
- 🔀 **Pull requests** with reviews, checks, drafts, review requests and a merge
  queue.
- 🛡️ **Per-path approval rules**, richer than GitHub's: one frontend reviewer _and_
  one lead for `frontend/`; three factory approvals and nobody else for
  `factory/`; an optional security sign-off that requests without blocking.
- ⚙️ **CI**: check runs and commit statuses gate merges; a pipeline format we own
  (`.korrekt/ci.yml`), a runner, short-lived per-job capabilities, and OIDC
  identity tokens so jobs can authenticate to clouds and Vault without secrets.
- 📦 **Releases** and assets, **webhooks** on repositories and organisations,
  **mirroring** in both directions, **notifications** in-app with opt-in email,
  **search** with GitHub qualifiers.
- 🔑 **Identity** without passwords: SSO, passkeys, email codes, device-flow sign-in
  for `gh`, sessions as rows, tokens as rows you can revoke.
- 🧭 **Administration**: audit log, provider settings, quotas, health, backups.

Everything above is in the free build. There is no paid tier, no seat counting
and no "advanced security" upgrade.

## 🚫 What it deliberately does not do

Each of these is a decision, recorded in `docs/contributor/decisions/`, not a gap
waiting to be filled.

- **No SSH transport.** HTTPS only.
- **No Git LFS.**
- **No forks.** You contribute from a proposal branch inside the repository:
  clone, commit, push to `refs/heads/pr/<you>/<branch>`, open a pull request.
  One master repository, no fork network.
- **No wiki, container/npm registry, Pages, Discussions, Gists, Sponsors,
  Codespaces.** Harbor and ECR do registries better than a forge can.
- **No custom roles.** GitHub's fixed roles, because clients project them.
- **No merge commits, no rebase merges.** Squash only.
- **No GitHub Actions and no GitLab CI.** The pipeline format is ours.

## 📖 Documentation

The instance serves its own documentation at `/docs` — installation, configuration,
administration, operations, CI and `gh` compatibility. It ships inside the image, so it
matches the version you run. The same pages live in the repository:

| Read this                                      | For                                            |
| ---------------------------------------------- | ---------------------------------------------- |
| [Installation](docs/admin/installation.md)     | the container, the volume, TLS, first sign-in  |
| [Configuration](docs/admin/configuration.md)   | every setting and what it changes              |
| [Administration](docs/admin/administration.md) | people, organisations, tokens, providers       |
| [Review policy](docs/admin/review-policy.md)   | the floor, the fallback, per-path requirements |
| [Operations](docs/admin/operations.md)         | backup, restore, upgrades, logs                |
| [Security](docs/admin/security.md)             | trust boundaries, secrets, what we do not do   |
| [Importing](docs/admin/import.md)              | from Forgejo or GitHub, one-way and resumable  |
| [Using Korrekt](docs/README.md)                | issues, pulls, reviews, CI, `gh`, the API      |

## 🔧 Under the hood

Korrekt is **not** a Git implementation, and does not try to be one. Git storage is a
separate substrate, [Enroute](https://enroute.sh), which serves smart HTTP, stores
objects and holds refs. Korrekt owns identity, policy and review state, and answers
Enroute's signed hooks.

In the image that is an implementation detail: Enroute runs on loopback, is never
published, and is configured by the entrypoint rather than by you. You only meet it
directly if you run the compose stack for development.

```
git / gh / editor
        │ HTTPS
        ▼
     proxy ─────────── :443
        │                    │
        │ /owner/repo.git    │ /api/v3, /api/graphql
        ▼                    ▼
     Enroute              Korrekt
   smart HTTP, S3        Hono on Bun
     gRPC ◀────────────────┘
        ▲   signed protobuf hooks
        │
        └──▶ rqlite (identity, policy, review state)
```

Local development uses `github.localhost`, the only host `gh` will accept over plain
HTTP; `docker compose up -d` brings that stack up. How `src/` is laid out is in
[development.md](docs/contributor/development.md).

## 📍 Where it stands

Usable and tested: over 1,300 tests, `bun check` clean. Git over HTTPS with authorization
on fetch and push; REST and GraphQL subsets `gh` uses; issues, pull requests,
reviews, per-path approvals, checks and statuses; branch protection; releases and
assets; webhooks; proposal branches instead of forks; pipelines with a leased
runner; notifications and opt-in mail; audit log; backup and restore; the
documentation site this README points at.

Uploads live in object storage when `KORREKT_S3_*` is configured and on the data
volume otherwise ([0024](docs/contributor/decisions/0024-file-storage.md)). The import
carries organisations, teams and repository webhooks, but never webhook secrets or
delivery history ([import](docs/admin/import.md)). `docs/contributor/roadmap.md`
keeps the list honest.

## 🧱 The rules we do not bend

Each exists because getting it wrong fails silently.

1. **The hook body is read once, as bytes.** The signature covers the bytes that
   arrived; anything that re-encodes first breaks every call.
2. **Signatures are verified against the configured endpoint URL**, never the
   arriving `Host`, which a proxy rewrites.
3. **A merge is a commit Korrekt pushes.** Moving a ref skips `pre_receive`, and
   therefore skips every policy rule.
4. **A push never creates a repository.** An unknown key is denied.
5. **Enroute's ports are never published.** It terminates no TLS and
   authenticates no caller.
6. **No replica holds unique state.** Any node may serve any request; the store
   provides the ordering.
7. **Hooks fail closed, and so does audit.** If a check cannot be made, the
   answer is no.

## 🤝 Contributing

The policy is three lines — tests, review, scope — and who wrote the patch never enters
into it. Why the project exists, and the rest of the rules, are in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE). Bundled icons keep their own notices under
`docs/contributor/design/`.
