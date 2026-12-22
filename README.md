<div align="center">

# Korrekt

**A self-hosted Git forge that `git`, `gh` and your editor already know how to use.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Deploy: one container](https://img.shields.io/badge/deploy-one%20container-brightgreen)](#-quick-start)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-black)](https://bun.sh)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange)](docs/contributor/roadmap.md#status)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/contributor/design/screenshots/pull-request-dusk.png">
  <img alt="A pull request in Korrekt: the repository's pull requests beside the pull, its merge status and the review buttons"
       src="docs/contributor/design/screenshots/pull-request-light.png">
</picture>

</div>

_Korrekt_ is Swedish for _correct_. It is one container you run yourself: a Git forge
that answers a GitHub Enterprise API, so `git`, `gh` and editors work unmodified, with a
web interface of its own. It is also a statement about how software should be built —
[that part is in CONTRIBUTING](CONTRIBUTING.md#why-korrekt-exists).

## 🚀 Quick start

```sh
docker run -d --name korrekt -p 80:80 -p 443:443 -v korrekt:/data \
  -e KORREKT_PUBLIC_URL=https://git.example.com \
  ghcr.io/korrekt/korrekt:0.0.261222221304
```

Once it's up, the first boot has written one administrator token:

```sh
docker exec korrekt cat /data/secrets/admin-token
```

> [!WARNING]
> Korrekt is under development. The store's schema and the Git storage format are not
> stable, so a later image may refuse a volume an earlier one wrote. Run it on data you
> can lose.

The rest is in [Installation](docs/admin/installation.md): the volume, TLS, upgrades,
backups, an identity provider, CI runners.

## ✨ What it does

- **Git over HTTPS** — clone, push, fetch, branches, tags, protection.
- **Secure by default** — policy is enforced on every fetch and push, personal
  repositories start private, tokens are stored hashed, and a check that cannot be made
  is a no.
- **Issues and pull requests** — labels, milestones, reviews, checks, a merge queue.
- **Per-path approval rules**, richer than GitHub's: what `frontend/` needs differs from
  what `factory/` needs.
- **CI** — a pipeline format of its own, a runner, per-job capabilities and OIDC tokens
  for jobs.
- **Releases, webhooks, mirrors, notifications, search.**
- **Passwordless sign-in** — SSO, passkeys, email codes, device flow for `gh`.
- **Administration** — audit log, providers, health, backups.

Everything is in the free build. There is no paid tier, no seat counting, no "advanced
security" upgrade.

## 🚫 What it does not do

**No SSH** (HTTPS only), **no Git LFS**, **no forks** (contribute from a branch inside the
repository), **no GitHub Actions**, **squash merges only**. Each is a decision, not a gap:
the [roadmap](docs/contributor/roadmap.md) has the full list, and
[docs/contributor/decisions/](docs/contributor/decisions/) says why.

## 📖 Documentation

The instance serves its own docs at `/docs`, so what you read matches the version you
run; the same pages are in [docs/](docs/README.md). How Korrekt is put together is in
[architecture.md](docs/contributor/architecture.md), and how to build it in
[development.md](docs/contributor/development.md).

## 🤝 Contributing

The policy is three lines — tests, review, scope — and who wrote the patch never enters
into it. Why the project exists, and the rest of the rules, are in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE). Bundled icons keep their own notices under
`docs/contributor/design/`.
