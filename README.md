# Korrekt

A self-hosted Git forge that pretends to be a GitHub Enterprise Server, so that
`git`, `gh`, and your editor's GitHub integration work without knowing the
difference.

*Korrekt* is Swedish for *correct*. That is the whole ambition: nothing clever in
the interface, everything correct underneath.

- **Status:** usable for a small team. Git over HTTPS, the REST and GraphQL
  subsets `gh` uses, OIDC browser sessions, repository browsing, issues,
  squash-merged pull requests, webhooks, a merge queue, code search, diffs and
  blame are in place. Policy is enforced on push, and the operations runbook
  covers backup, restore and upgrades.
- **Scope:** a personal hobby project. Built in spare time, on personal
  hardware, at personal expense.
- **Goal:** a self-hosted replacement for Forgejo, with a web UI that looks and
  behaves like GitHub.
- **The web UI is a client of Korrekt's own API** (D19). It signs in with an
  OIDC session (or the env-gated development login), then reads and writes
  repositories, issues and pull requests through the same REST surface `gh`
  uses.

[`docs/0002-roadmap.md`](docs/0002-roadmap.md) is the honest list of how far that
is from here.

## What it is not

Korrekt is not a Git implementation. It does not speak the Git wire protocol,
store objects, or compute diffs. [Enroute](https://enroute.sh) does all of that.
Korrekt owns the parts Enroute deliberately does not: who you are, what you may
do, and the review workflow.

It is also, by decision, **HTTPS-only and without Git LFS** (D1, D20). There is no
`git@host:owner/repo.git` and there are no LFS pointers. If either is a
requirement, Korrekt is the wrong tool — that is a routing decision, not
something to work around.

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

Enroute asks Korrekt a question on every Git request, over a signed HTTP hook.
That question — *may this actor do this?* — is the entire permission system.

## Design in one paragraph

One upstream OIDC identity provider, no user table. One stateless HMAC token that
is simultaneously the Git password and the `gh` token, no token table.
Authorization is a function of token claims, no permission table. The only state
Korrekt owns is review state — pull requests, issues, comments — kept as an
append-only JSONL log with an in-memory projection, because it mirrors how both
Enroute and Git itself work: a log plus a projection. No SQL database, no
daemon, no migrations.

The full reasoning, including what was rejected, is in
[docs/0001-architecture.md](docs/0001-architecture.md).

## Running it

Everything is containerized. Nothing is installed on the host.

```sh
docker compose up -d --build
```

That is the whole command. It brings up the app, Enroute, the proxy, a
development IdP on `127.0.0.1:8899` and a mail sink on `127.0.0.1:8025`.

The app image copies `src/` at build time, so re-run that command after pulling
or editing code — otherwise `http://github.localhost` keeps serving the build it
was created from.

For the browser UI, set a session secret and, locally, enable development
sign-in:

```sh
echo 'KORREKT_SESSION_SECRET='$(openssl rand -base64 32) >> .env
echo 'KORREKT_DEV_LOGIN=1' >> .env
docker compose up -d
```

`KORREKT_DEV_LOGIN=1` makes a session from whatever identity you type. Never
enable it on a host other people can reach. With an OIDC issuer configured,
browser sign-in redirects to that issuer. Register
`${KORREKT_PUBLIC_URL}/login/callback` as the redirect URI, enable PKCE, and
set `KORREKT_OIDC_ISSUER`, `KORREKT_OIDC_CLIENT_ID` and, for a confidential
client, `KORREKT_OIDC_CLIENT_SECRET`. Groups come from
`KORREKT_OIDC_GROUPS_CLAIM` and map to `korrekt:<owner>:read|write`.
Development sign-in is refused while an issuer is configured, unless it is
explicitly enabled too — then the page offers both.

To try SSO, point the app at the development IdP the stack already runs:

```sh
# in .env:
#   KORREKT_OIDC_ISSUER=http://idp.localhost:8899
#   KORREKT_OIDC_CLIENT_ID=korrekt
#   KORREKT_OIDC_INTERNAL_URL=http://idp:8899
docker compose up -d --build app
```

The IdP serves discovery, the authorize form, the token endpoint, JWKS, userinfo and
`/logout`, with four identities: `octocat` (admin), `dana`, `nobody` (sends no
groups) and `unverified` (an address the provider says is unverified, which
sign-in refuses). `KORREKT_OIDC_INTERNAL_URL` is the split-horizon case: the app
fetches discovery, token and keys from a name it can resolve, while the browser
is redirected to the issuer's real URL.

Then, in another directory:

```sh
git init -b main hello && cd hello
echo "# hello" > README.md
git add README.md && git commit -m "First commit"
git push http://github.localhost/hello.git main
```

```sh
git clone http://github.localhost/hello.git
```

`github.localhost` is not arbitrary. It is the one hostname `gh` will talk to
over plain HTTP, which is why local development needs no certificates. Hooks are
off by default, so every request may read and push; keep the stack on loopback.

To enable hooks once the verifier has a key:

```sh
echo 'ENROUTE_HOOKS_FLAGS=--hooks http://app:3000/api/enroute/hooks --enable authorize,pre_receive,post_receive' > .env
docker compose up -d
```

A failing hook fails **every** Git request. That is the design, not a bug.

With hooks on, every Git request needs an access token, minted with the same
secret the app was given:

```sh
KORREKT_TOKEN_SECRET=... bun run token --sub user-1 --groups korrekt:acme:write
git clone http://token@github.localhost/acme/widgets.git
```

Groups decide access: `korrekt:<owner>:write` implies read. There is no user
table — the token *is* the identity.

## Working on it

```sh
bun install
bun test    # unit tests, including the published Enroute signing vectors
bun check   # typecheck, built into Bun
bun run dev # run the app outside compose
```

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
| `src/webhooks/` | Signed outbound deliveries and SSRF guard |
| `src/policy/` | Squash merge, merge queue and notifications |
| `proto/` | Enroute's `.proto` files, vendored from the pinned tag |
| `tests/` | `bun test` unit and route tests |
| `docs/0001-architecture.md` | Every decision, and why |
| `docs/0003-operations.md` | Backup, restore, upgrades, logs and webhooks |
| `docs/phase-0-1-checklist.md` | The executable plan, with acceptance criteria |
| `.reference/enroute/` | Shallow clone of Enroute at the pinned tag (gitignored) |

## Constraints that are not negotiable

These exist because getting them wrong is silent, not because they are style.

1. **The hook body is read once, as bytes.** The signature covers the exact bytes
   that arrived. Any framework that parses or re-encodes the body first breaks
   every call.
2. **The signature is verified against the configured endpoint URL**, never the
   arriving `Host` header, which a proxy rewrites.
3. **`@authority` and `@path` with one byte of difference means every hook is a
   401** with no explanation. This is the single most common way to break it.
4. **Enroute's gRPC port is never published.** It does not terminate TLS and does
   not authenticate API callers.
5. **A merge is a commit Korrekt pushes.** Moving a ref through the API skips
   `pre_receive`, and therefore skips every policy check Korrekt has.
6. **One writer process.** The JSONL projection is safe with exactly one.

## What works today

- `git clone`, `git push` and `git fetch` over HTTPS, with access tokens and
  group-based permissions.
- `authorize`, `pre_receive`, `post_receive` and `visible_refs` hook handling.
  A repository the registry does not know answers `DENIAL_NOT_FOUND`, so a push
  cannot mint one.
- REST tier 1 under `/api/v3`: users, `/meta`, `/rate_limit`, repository
  create/get/patch/delete, contents, refs, trees, blobs, branches, tags,
  commits and compare. `gh auth status`, `gh repo list <owner>` and
  `gh repo view` work against it.
- A GraphQL endpoint at `/graphql` and `/api/graphql` with the viewer,
  repository and repository-owner queries `gh` uses for those commands.
- A browser UI for the repository list, README, tree, file, commit list, commit
  page, branches, tags, issues, pull requests, reviews and access tokens. It uses
  a custom monochrome design system with 16px body type, 2px rules and a
  yellow signal color; no CSS framework.
- Issues with comments, labels, assignees and milestones, including a dense issue
  board — reporter, assignee, milestone, comments and filters that survive a
  reload — and a milestones page with progress, close and reopen. Pull requests
  with reviews, review comments, reviewers requested by person or team, and a
  squash merge.
- Public repositories readable and cloneable without an account: `git clone` and the
  read pages work for anonymous visitors, while every write still needs a token and
  private repositories stay claims-only (D31).
- Branch protection enforced in `pre_receive`: a direct push to the default
  branch is refused with a reason, force-pushes and deletes are refused, and
  the first push may create the branch.
- `gh issue create/list/view/edit/reopen/comment/close` and
  `gh pr create/list/view/review/diff/checks/status/ready/merge/close`. What every
  `gh` command does against this API, and what it does not, is in
  [`docs/0005-gh-cli-compatibility.md`](docs/0005-gh-cli-compatibility.md).
- Project settings split into General (facts, archive, clone URL), Branches,
  Webhooks and a Danger zone whose delete needs the repository name typed out.
- Branch protection rules editable from repository settings, with required
  approvals, stale-review dismissal, no force-push and no delete enforced in
  `pre_receive`.
- Team review rules: "1 approval from Core **and** 1 from Security", additive on
  the flat count, enforced identically at the merge button, in the merge queue and
  in GraphQL.
- Groups and teams: one-level groups (no sub-groups), teams with members and
  maintainers, group pages and settings. Profiles with a display name, bio and
  links, and a light/dark switch in the header (per browser, with System as the
  default).
- Teams, with members, maintainers, review routing and **repository grants**: give a team
  read, write or admin on a repository and every member gets it. Grants only ever add.
- Groups whose membership is decided by the identity provider **or** by a roster you
  manage in Korrekt — per group. With no identity provider at all, Korrekt is the
  authority: create a group, add people, and they can read and push. With one, claims stay
  authoritative and each group can still opt out of them.
- A group-wide issue board: every open issue across a group's repositories in one
  table, filterable by repository, assignee and label, with each row linking to its
  repository and issue.
- Profiles with an uploaded avatar (type sniffed from the bytes, SVG refused), follow and
  followers, a `login/login` README rendered on the page, and a JSON export of everything
  you authored.
- Notifications for issue and pull-request events, with a list and mark-read — and opt-in
  email through your own SMTP relay, queued and retried so a slow relay never delays the
  comment that caused it. `bun run mail` starts a development sink (SMTP on 2525, viewer on
  8025) so the feature is testable without an inbox, including email verification links.
- Sessions you can see and end: **Settings → Sessions** lists the browsers signed in to
  your account, and "sign out everywhere" revokes all of them through the same list access
  tokens use.
- OIDC sign-in with PKCE, state and nonce validation, and JWKS rotation.
- `gh auth login --hostname <your-host>` signs in through the OAuth device flow, the
  same way it does against a GHES instance: the CLI prints a code, you approve it in
  the browser, and it stores an ordinary access token.
- Search over repositories, issues, pull requests and file contents with
  GitHub-style qualifiers; code search is bounded and permission-checked.
- Pipelines from `.korrekt/ci.yml`, started by a push or a merge: runs and jobs, a worker
  that leases one job at a time (Docker, `--ephemeral` for autoscaling), live logs, and a
  check run per job so required checks block the merge. `bun run runner` is the worker,
  and `docker compose up -d runner` runs it beside the stack. See
  [docs/0006-ci.md](docs/0006-ci.md).
- Releases with notes and binary assets, stored on the data volume.
- Webhooks on a repository **or on a group** — one signed delivery log, a redelivery button
  and a ping that proves the endpoint and the secret work. A group hook receives the events
  of every repository the group owns.
- A serialized merge queue that rechecks the head and protection rules
  immediately before merging.
- Unified diffs on commits, compares and pull requests, with `.diff`/`.patch`
  suffixes, plus bounded blame.
- Stars and watches from the repository header, with counts in REST and GraphQL;
  metrics, readiness, an admin status page, structured JSON logs, and a
  checksummed backup/restore pair (`bun run backup`, `bun run restore`) with a
  rehearsed round-trip test.
- An append-only audit log: sign-in, token minting and revocation, repository,
  protection, review, merge, group, team and webhook changes, each with the actor,
  the address the proxy reported, and a filterable view at `/admin/audit` (and
  `/groups/<group>/audit` for admins of that group) that exports to CSV. Credentials
  are never written to it.

**Everything here is free.** There is no paid tier, no seat counting and no
"advanced security" upgrade: team rules, multi-approval and every other review
control ship to every installation.

Not built yet: mirroring, and the VS Code pull-request extension's full GraphQL
surface.
GraphQL covers the repository, issue and pull-request operations `gh` sends;
status checks and teams are empty but shaped. [`docs/0002-roadmap.md`](docs/0002-roadmap.md) keeps
that list honest. Operations, backup/restore and the upgrade procedure are in
[`docs/0003-operations.md`](docs/0003-operations.md).

## License

Not chosen yet.
