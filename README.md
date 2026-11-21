# Korrekt

A self-hosted Git forge that speaks GitHub Enterprise Server, so `git`, `gh` and
your editor work unmodified. *Korrekt* is Swedish for *correct*.

It is also a statement about how software should be built.

---

## Code should be free

Software has never been cheaper to produce, and it has never been more
thoroughly locked up. These two facts are now incompatible, and something has to
give.

### Code is free now

For most of computing history, source code was expensive because writing it
cost human hours. That constraint is gone. A model can produce a working
implementation of a routine that took a week in an afternoon. It can port a
library, write the tests, translate a codebase, or produce five candidate
designs before lunch. Code is becoming effectively infinite and effectively
free.

When a resource becomes infinite, guarding it becomes pointless. You cannot
build a moat out of sand.

### The only race that matters is innovation

If anyone can generate code, then code is not the advantage. What remains is
**the speed at which you turn an idea into something that works**. Whoever
innovates faster wins, and everyone else is renting their position from
someone faster.

That has a hard consequence: every hour spent deciding *who is allowed to
write* is an hour not spent shipping. Every contribution rejected for its
provenance is time handed to a competitor who does not care. Gatekeeping
authorship is not rigour. It is self-harm at speed.

### Who wrote the code does not matter

A human wrote it, a machine wrote it, a human and a machine argued about it —
we do not ask, because the answer does not change the result. The compiler does
not care. The tests do not care. Your users certainly do not care.

What matters is whether the code is right.

So we judge the patch, not the author:

- **It has tests.** Behaviour this change introduces or fixes is covered by
  tests that would fail without it. The hook path is security-critical; it is
  never exempt.
- **It was reviewed.** Someone looked at the diff and the reasoning and is
  willing to put their name on it. Review is where judgement enters, and it is
  the only place it needs to.
- **It is in scope.** It belongs in a forge. We are not shipping a database
  engine, a container orchestrator or a machine-learning framework, however
  good the patch is.

Meet those three and it goes in. Every other criterion is a distraction.

**This puts us directly against Forgejo.** Forgejo has moved toward asking
contributors to disclose, restrict or forgo AI assistance, treating the tool as
a suspect rather than the work as the evidence. We think that is a category
error, and a fatal one: it optimises for the comfort of the reviewer at the
expense of the thing reviewers exist to produce. A project that distrusts every
fast contribution will be out-innovated by one that merely checks them.

### Free means free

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

### This is a manifesto, not a slogan

Korrekt is a hobby project, built in spare time, on personal hardware, at
personal expense. It is small. It is opinionated. It exists because the
alternative — a forge that distrusts fast work and charges for basic controls —
is a place we do not want to build software in.

The beliefs above are load-bearing. They are why the project exists at all.

---

## What Korrekt is

A self-hosted replacement for Forgejo that presents itself to clients as GitHub
Enterprise Server: `git` over HTTPS, the REST and GraphQL subsets `gh` relies
on, and a web UI that behaves like GitHub.

It is **not** a Git implementation. [Enroute](https://enroute.sh) serves smart
HTTP, stores objects and holds refs. Korrekt owns identity, policy and review
state, and answers Enroute's signed hooks.

```
git / gh / VS Code
        │ HTTPS
        ▼
    Caddy  ──── :443 ────────────────────────────────
      │                       │
      │ /owner/repo.git       │ /api/v3, /api/graphql
      ▼                       ▼
   Enroute                 Korrekt
   Git smart HTTP          Hono on Bun
   gRPC ───────────────────▶
      ▲                       │
      └── signed protobuf ────┘
          hooks
                              │
                              ▼
                        append-only JSONL
```

The design is one paragraph: one upstream OIDC identity provider and no user
table; one stateless HMAC token that is both the Git password and the `gh`
token, and no token table; authorisation as a function of token claims, and no
permission table. The only state Korrekt owns is review state — issues, pull
requests, comments — as an append-only JSONL log with an in-memory projection,
because that is how both Enroute and Git work: a log plus a projection. No SQL
database, no daemon, no migrations. The reasoning, including what was rejected,
is in [docs/0001-architecture.md](docs/0001-architecture.md).

It is HTTPS-only and has no Git LFS (D1, D20). There is no
`git@host:owner/repo.git` and there are no LFS pointers. If either is a
requirement, this is the wrong tool — that is a routing decision, not something
to work around.

## Run it

Everything is containerized. Nothing is installed on the host.

```sh
docker compose up -d --build
```

That brings up the app, Enroute, the proxy, a development IdP on
`127.0.0.1:8899` and a mail sink on `127.0.0.1:8025`. The app image copies
`src/` at build time, so re-run it after editing code — otherwise
`http://github.localhost` keeps serving the build it was created from.

For the browser UI, set a session secret and, locally, enable development
sign-in:

```sh
echo 'KORREKT_SESSION_SECRET='$(openssl rand -base64 32) >> .env
echo 'KORREKT_DEV_LOGIN=1' >> .env
docker compose up -d
```

`KORREKT_DEV_LOGIN=1` makes a session from whatever identity you type. Never
enable it on a host other people can reach. With an OIDC issuer configured,
sign-in redirects there instead: register
`${KORREKT_PUBLIC_URL}/login/callback`, enable PKCE, and set
`KORREKT_OIDC_ISSUER`, `KORREKT_OIDC_CLIENT_ID` and, for a confidential client,
`KORREKT_OIDC_CLIENT_SECRET`. Groups come from `KORREKT_OIDC_GROUPS_CLAIM` and
map to `korrekt:<owner>:read|write`. `KORREKT_OIDC_INTERNAL_URL` handles the
split-horizon case where the app resolves a name the browser cannot.

The bundled IdP offers four identities: `octocat` (admin), `dana`, `nobody`
(sends no groups) and `unverified` (an address the provider marks unverified,
which sign-in refuses).

```sh
git init -b main hello && cd hello
echo "# hello" > README.md
git add README.md && git commit -m "First commit"
git push http://github.localhost/hello.git main
git clone http://github.localhost/hello.git
```

`github.localhost` is not arbitrary: it is the one hostname `gh` will talk to
over plain HTTP, which is why local development needs no certificates. Hooks
are off by default, so every request may read and push — keep the stack on
loopback.

To turn policy on:

```sh
echo 'ENROUTE_HOOKS_FLAGS=--hooks http://app:3000/api/enroute/hooks --enable authorize,pre_receive,post_receive' > .env
docker compose up -d
```

A failing hook fails **every** Git request. That is the design, not a bug. With
hooks on, every Git request needs a token minted with the same secret:

```sh
KORREKT_TOKEN_SECRET=... bun run token --sub user-1 --groups korrekt:acme:write
git clone http://token@github.localhost/acme/widgets.git
```

Groups decide access: `korrekt:<owner>:write` implies read. There is no user
table — the token *is* the identity.

## Work on it

```sh
bun install
bun test     # unit tests, including the published Enroute signing vectors
bun check    # typecheck, built into Bun
bun run dev  # the app outside compose
```

Bun only. No npm, pnpm, yarn or Node; `bun.lock` is the one lockfile and is
committed. Dependencies are deliberately minimal — Hono and `graphql` are the
runtime dependencies — and the goal is to keep it that way.

## Layout

| Path | What |
|---|---|
| `src/app.ts` | The HTTP surface: hooks, REST, GraphQL and the UI |
| `src/enroute/hooks/` | Signature verification and the hook contract |
| `src/enroute/grpc/` | The hand-rolled HTTP/2 gRPC client |
| `src/enroute/api/` | Typed Enroute calls and the repository registry |
| `src/store/` | Append-only JSONL review state and its projection |
| `src/api/v3/` | REST tier 1 |
| `src/api/graphql/` | The GraphQL subset `gh` asks for |
| `src/auth/` | OIDC, sessions, access tokens and credentials |
| `src/web/` | Server-rendered Hono JSX pages |
| `src/webhooks/` | Signed outbound deliveries and the SSRF guard |
| `src/policy/` | Squash merge, merge queue and notifications |
| `proto/` | Enroute's `.proto` files, vendored from the pinned tag |
| `tests/` | `bun test` unit and route tests |
| `docs/0001-architecture.md` | Every decision, and why |
| `docs/0003-operations.md` | Backup, restore, upgrades, logs and webhooks |
| `docs/0004-design-and-accessibility.md` | The visual system and its rules |
| `docs/0006-ci.md` | Pipelines, the runner and check runs |
| `docs/design/` | The visual contract, and the mocks the app is measured against |
| `.reference/enroute/` | Shallow clone of Enroute at the pinned tag (gitignored) |

## The rules we do not bend

These exist because getting them wrong fails silently, not because they are
style.

1. **The hook body is read once, as bytes.** The signature covers the exact
   bytes that arrived; anything that parses or re-encodes first breaks every
   call.
2. **The signature is verified against the configured endpoint URL**, never the
   arriving `Host` header, which a proxy rewrites.
3. **One byte of difference in `@authority` or `@path` is a 401 with no
   explanation.** This is the most common way to break the integration.
4. **Enroute's ports are never published.** It does not terminate TLS and does
   not authenticate API callers.
5. **A merge is a commit Korrekt pushes.** Moving a ref through the API skips
   `pre_receive`, and therefore skips every policy.
6. **One writer process.** The JSONL projection is safe with exactly one.

## Where it stands

Usable for a small team. Working today: Git over HTTPS with group-based
permissions and branch protection enforced on push; the REST and GraphQL
subsets `gh` uses, including issues, reviews, checks, status and merge; OIDC
sessions plus the OAuth device flow; repository browsing, diffs and blame;
issues with labels, assignees, milestones and a dense board; pull requests with
team review rules and a serialized merge queue; code search with GitHub
qualifiers; a console view of issues, pull requests and files, with a command palette
(`Ctrl/⌘ K`); releases and assets; webhooks on repositories and groups; pipelines from
`.korrekt/ci.yml` with a leased runner; notifications and opt-in email; an append-only audit
log; metrics, readiness and a checksummed backup/restore.

Every one of those is in the free build. There is no paid tier, no seat
counting and no "advanced security" upgrade.

Not built yet: mirroring, and the VS Code pull-request extension's full GraphQL
surface. [docs/0002-roadmap.md](docs/0002-roadmap.md) keeps that list honest,
[docs/0003-operations.md](docs/0003-operations.md) covers running it, and
[docs/0005-gh-cli-compatibility.md](docs/0005-gh-cli-compatibility.md) records
what each `gh` command does and does not do here.

## License

Not chosen yet. When it is, it will be a free one.
