<div align="center">

# Korrekt

**A self-hosted Git forge that `git`, `gh` and your editor already know how to use.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Deploy: one container](https://img.shields.io/badge/deploy-one%20container-brightgreen)](#-quick-start)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-black)](https://bun.sh)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange)](#-where-it-stands)

</div>

_Korrekt_ is Swedish for _correct_. It is a self-hosted Git forge with an API that
`git`, `gh` and editors talk to unmodified, and a web interface of its own.

It is also a statement about how software should be built — [that part is below](#-why-korrekt-exists).

## 🚀 Quick start

One container, one address, nothing else to install and nothing underneath to configure:

```sh
docker run -d --name korrekt -p 80:80 -p 443:443 -v korrekt:/data \
  -e KORREKT_PUBLIC_URL=https://git.example.com \
  ghcr.io/korrekt/korrekt:0.0.261130215000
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
HTTP; `docker compose up -d` brings that stack up. For contributors, `src/` is laid
out like this:

| Path                        | Contains                                                       |
| --------------------------- | -------------------------------------------------------------- |
| `src/app.ts`                | `createApp(...)` and the route table                           |
| `src/enroute/hooks/`        | Hook route, signature verification, protobuf decoder           |
| `src/enroute/grpc/`         | Hand-rolled HTTP/2 gRPC client                                 |
| `src/enroute/api/`          | Typed Enroute calls, repository registry                       |
| `src/store/`                | The store and its schema                                       |
| `src/policy/`               | Access, approvals, checks, merge, merge queue                  |
| `src/api/v3/`               | REST tier                                                      |
| `src/api/graphql/`          | The GraphQL subset `gh` asks for                               |
| `src/auth/`                 | OIDC, sessions, tokens, passkeys                               |
| `src/ci/`, `src/runner/`    | Pipelines, scheduler, runner                                   |
| `src/web/`                  | Server-rendered pages, console view, avatars                   |
| `docs/user/`, `docs/admin/` | Published documentation                                        |
| `docs/contributor/`         | Architecture, development, roadmap, design contract, decisions |
| `proto/`                    | Enroute's protos, vendored from the pinned tag                 |
| `tests/`                    | `bun test` unit and route tests                                |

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

The manifesto below is the contribution policy: tests, review, scope. Meet those
three and it goes in, whoever or whatever wrote it. Start with
`docs/contributor/development.md`.

## 💬 Why Korrekt exists

### Code should be free

Software has never been cheaper to produce, and it has never been more
thoroughly locked up. These two facts are now incompatible, and something has to
give.

#### Code is free now

For most of computing history, source code was expensive because writing it
cost human hours. That constraint is gone. A model can produce a working
implementation of a routine that took a week in an afternoon. It can port a
library, write the tests, translate a codebase, or produce five candidate
designs before lunch. Code is becoming effectively infinite and effectively
free.

When a resource becomes infinite, guarding it becomes pointless. You cannot
build a moat out of sand.

#### The only race that matters is innovation

If anyone can generate code, then code is not the advantage. What remains is
**the speed at which you turn an idea into something that works**. Whoever
innovates faster wins, and everyone else is renting their position from
someone faster.

That has a hard consequence: every hour spent deciding _who is allowed to
write_ is an hour not spent shipping. Every contribution rejected for its
provenance is time handed to a competitor who does not care. Gatekeeping
authorship is not rigour. It is self-harm at speed.

#### Who wrote the code does not matter

A human wrote it, a machine wrote it, a human and a machine argued about it —
we do not ask, because the answer does not change the result. The compiler does
not care. The tests do not care. Your users certainly do not care.

What matters is whether the code is right.

So we judge the patch, not the author:

- ✅ **It has tests.** Behaviour this change introduces or fixes is covered by
  tests that would fail without it. The hook path is security-critical; it is
  never exempt.
- 👀 **It was reviewed.** Someone looked at the diff and the reasoning and is
  willing to put their name on it. Review is where judgement enters, and it is
  the only place it needs to.
- 🎯 **It is in scope.** It belongs in a forge. We are not shipping a database
  engine, a container orchestrator or a machine-learning framework, however
  good the patch is.

Meet those three and it goes in. Every other criterion is a distraction.

**This puts us directly against Forgejo.** Forgejo has moved toward asking
contributors to disclose, restrict or forgo AI assistance, treating the tool as
a suspect rather than the work as the evidence. We think that is a category
error, and a fatal one: it optimises for the comfort of the reviewer at the
expense of the thing reviewers exist to produce. A project that distrusts every
fast contribution will be out-innovated by one that merely checks them.

#### Free means free

If code is free, then the features built from it should not be rescued behind a
licence key the moment they become useful.

We are against the GitLab model: ship a feature that is plainly part of running
a forge, then make it an "Ultimate" checkbox. Advanced merge-request approval
workflows are not a premium product — they are the difference between a review
process that works and one that pretends. Extensive issue fields, built-in
service-management forms, custom roles and security policies belong in the
product, in every installation, for everyone.

We are against the Grafana model, which puts OIDC group synchronisation behind
an Enterprise licence. Synchronising groups from the identity provider is not a
luxury; it is how you avoid maintaining two sources of truth about who your
colleagues are. Charging for it is charging for not having a security hole.

**Especially security.** There is no honest business case for withholding a
security control from the people who cannot afford it. A paywalled audit log,
approval rule, role model or vulnerability check is not a feature tier. It is a
liability sold to the next customer as an upgrade. If a control exists in
Korrekt, it exists for every installation, in the free build, with no seat
count and no "contact sales".

That business model is not merely outdated. It is unethical, and it depends on
the customer not noticing what it is doing. We are not going to pretend
otherwise to fit in.

#### This is a manifesto, not a slogan

Korrekt is a hobby project, built in spare time, on personal hardware, at
personal expense. It is small. It is opinionated. It exists because the
alternative — a forge that distrusts fast work and charges for basic controls —
is a place we do not want to build software in.

The beliefs above are load-bearing. They are why the project exists at all.

## License

MIT. See [LICENSE](LICENSE). Bundled icons keep their own notices under
`docs/contributor/design/`.
