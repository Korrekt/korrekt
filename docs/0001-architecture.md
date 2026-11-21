# 0001 — Architecture

- **Status:** Accepted
- **Date:** 2026-11-12
- **Supersedes:** the "Build a Git Web Interface / Lightweight Forge on Enroute" plan of 2026-11-12
- **Scope:** substrate, transport, identity, persistence, API surface

## Context

Korrekt is a self-hosted code host. It is not a Git implementation. Enroute terminates
Git smart HTTP, stores repository objects in an object store, and keeps refs in a
replicated log. Everything product-shaped — identity, policy, review state — belongs to
Korrekt.

Two goals shape every decision below:

> **Korrekt aims to be a self-hosted replacement for Forgejo** — a complete forge, not a
> Git host with an API bolted on.
>
> **Existing tools should believe they are talking to an on-premises GitHub Enterprise
> Server.** `git`, `gh`, VS Code and CI scripts are clients that know nothing about
> Korrekt.

The web UI is a first-class deliverable and must look and behave like GitHub. It is,
however, a **client of Korrekt's own public API** (D19), so the two requirements reinforce
rather than fight each other.

Operator constraints, in order of force:

1. Nothing installed on the host. Everything runs in containers.
2. HTTPS only.
3. Exactly one upstream identity provider (OIDC).
4. Avoid operating a SQL database if it can be avoided honestly.

## Decisions

### D1 — HTTPS-only Git transport

No SSH, no `git://`. Single transport, single auth surface: one `Authorization` header.

*Why:* Enroute supports only Git smart HTTP; SSH is roadmap. Choosing HTTPS-only is not
a concession, it is the substrate's only mode, and it collapses the auth story to one
code path.

*Consequences:* `git` needs an HTTP credential. Credential helpers, `netrc`, and `gh`
token storage are the only mechanisms users need.

This is permanent, not a temporary limitation: decided 2026-11-19 and recorded again as
D20. People arriving from Forgejo will type `git@host:owner/repo.git`; it will not work,
and that is a documented divergence rather than an oversight.

### D2 — Everything containerized, image versions pinned

Enroute runs from `ghcr.io/enroute-sh/enroute`, pinned to the tag in `compose.yaml` —
never `latest` and never `curl | sh`. Compose from the first commit, not at deployment time.
A version literal lives in the file that consumes it, and prose refers to that file rather
than copying the number.

*Why:* The operator will not install Enroute on the host. Separately, Enroute documents
that `latest` moves and can be rebuilt while a version tag names one image and is not
rebuilt; and that storage format and configuration keys may change in any `0.x`
release, with no rolling upgrade and no supported downgrade.

*Consequences:* `--host 0.0.0.0` is mandatory inside the container, or the published
ports reach a loopback-bound listener. Port 50051 (gRPC) is never published, because
Enroute does not terminate TLS or authenticate API callers.

The rule covers every service, not only Enroute: the proxy and the app service are pinned
in `compose.yaml`, the app's base image in `Dockerfile`, and the default image for
`.korrekt/ci.yml` in `src/ci/config.ts`. A bump is an edit there; these documents follow by
reference. `docs/0006-ci.md` is the one place that names the CI default, because a pipeline
author has to know what the parser will run when `image` is omitted.

### D3 — One upstream IdP; no session or user tables

OIDC authorization-code flow against a single issuer. Sessions are an encrypted JWE
cookie. Identity is the token's claims: `sub`, `email`, `name`, `groups`.

*Why:* A users table, a sessions table, and a collaborators table are three
synchronisation problems and three sources of truth for one fact — who someone is. The
IdP already owns that fact.

*Consequences:* Korrekt has no user records. Anything that needs a durable handle on a
person uses the IdP `sub` string. If an IdP is unavailable, sign-in is unavailable; that
is accepted. The redirect URI is `${KORREKT_PUBLIC_URL}/login/callback`, and the flow
uses PKCE, a sealed state/nonce cookie and the issuer's discovered JWKS. The
development form is refused while an issuer is configured *unless* development sign-in is
explicitly enabled too, in which case the page offers both.
Revising D3 (kept here rather than as its own decision, because it refines the same
mechanism):

- **An unverified email is refused.** If the provider says `email_verified: false`, sign-in
  fails with that reason instead of storing an address Korrekt would later mail.
- **Signing out ends the provider session too,** through the discovered
  `end_session_endpoint` with `post_logout_redirect_uri`. A local sign-out that the
  provider silently undoes on the next visit is not a sign-out.
- **`KORREKT_OIDC_INTERNAL_URL` is the split-horizon escape hatch.** Discovery, token and
  keys are fetched from that base when the issuer's hostname is not resolvable from the app
  (a container next to its IdP); the document's `issuer` must still match exactly, and
  `authorization_endpoint` is never rewritten because that URL belongs to the browser.
- **`prompt=none` is supported** by the flow and answered by the development provider with
  `login_required`, which is the failure a silent renew has to handle. Korrekt does not yet
  renew silently or with refresh tokens; that is the remaining gap in this area.
- **The session rotates while it is in use.** The cookie lives eight hours, and it is
  replaced once half of that has passed — on a response that already ran, so the proxied
  API call still sees a valid cookie. The old record is closed and its `jti` revoked with
  its own expiry, so a copy of a rotated cookie stops working at once instead of at
  leisure. `signedInAt` is stamped once and preserved, capping the chain at 30 days: a
  browser in use stays signed in, a stolen cookie still ages out.
- **Signing out revokes, it does not merely forget.** `/logout` ends the session record and
  writes the `jti` into the same revocation list as sign-out-everywhere; rotation leaves
  exactly one live record per browser, so that list stays small.
- The development provider in `dev/idp` is a real OpenID Provider — discovery, authorize
  form, token, JWKS, userinfo, end-session, identities including one with no groups and one
  with an unverified address — so the whole round trip is testable in-process and by hand.
  It is development tooling: it authenticates nobody and must never be reachable off-host.

### D4 — One stateless HMAC access token as the only Git/`gh` credential

The web UI can mint an access token: `HMAC(secret, {sub, email, groups, exp})`. That
token is simultaneously the Git password (HTTP Basic) and the `gh` token.

*Why:* IdP ID tokens expire in minutes. Git credential helpers and `gh` cache tokens, so
handing them a short-lived JWT produces unreproducible 401s. A stateless token needs no
storage, no rotation job, and no session store.

*Consequences and limits:*
- Revoking a single token requires a revocation list (small JSONL) or rotating the
  signing secret, which revokes **all** tokens. This is the accepted trade-off; it is the
  same trade-off walgit documents for its own token format.
- Mitigation: short lifetime (30 days), `sub` embedded so an incident is attributable.
- Token verification for Git happens in the `authorize` hook; the REST tier checks the same
  tokens in its own middleware, and both refuse what they cannot verify.

### D5 — Authorization is a function of claims, not of tables

Access = `f(claims, repoKey)`. Example scheme: a group named `korrekt:<owner>:write`
grants write on `owner/*`; `korrekt:<owner>:read` grants read.

*Why:* Enroute asks Korrekt "may this actor do this?" on every Git request. If the answer
is a pure function of claims already in the token, there is nothing to look up, nothing
to keep in sync, and nothing to denormalise.

*Consequences:* Group naming becomes a public contract. Renaming a group is a breaking
change equivalent to a permission change. Revising: D36 keeps this as the default and
lets an individual group opt out of the IdP and keep its roster in Korrekt instead, because
a deployment without an identity provider otherwise cannot manage a single group.

### D6 — Enroute is the source of truth for repositories; Korrekt owns policy and review

| Fact | Owner |
|---|---|
| Repository existence, key | Enroute |
| Refs, default branch, commit graph, trees, blobs, diffs | Enroute |
| Who exists | IdP |
| Who may do what | Korrekt (from claims) |
| Pull requests, issues, comments, reviews | Korrekt |

*Why:* Duplicating the repository list into Korrekt creates a second authority that can
disagree with the first. `ListRepositories` and `ListRefs` already answer "what repos are
there and what is the default branch".

*Consequences:* A repository list built from Korrekt's data will be stale. Build it from
Enroute, then filter by claims.

### D7 — Persistence: append-only JSONL with an in-memory projection

The only state Korrekt truly owns is review state: pull requests, issues, comments,
reviews. That is an append-heavy, read-by-key dataset.

```
data/<owner>/<repo>/pulls.jsonl
data/<owner>/<repo>/issues.jsonl
data/<owner>/<repo>/comments.jsonl
data/<owner>/<repo>/snapshot.json      # folded projection, replaced atomically
data/revocations.jsonl
```

- Append on mutation, then `fsync`.
- Keep projections in memory behind a `Store` interface.
- Fold to `snapshot.json` on a size or time threshold; write to `tmp` then `rename`, which
  is atomic on the same filesystem.
- On boot: read snapshot, replay the tail.

*Why:* It mirrors the substrate. Enroute is a replicated log plus a projection; walgit is
a WAL plus a projection. This is the same shape one level up, so the mental model does
not fork. It also needs no server process, no migrations, and no ORM.

*Consequences — these are real, not theoretical:*
1. **Exactly one writer process, forever.** Use a `globalThis` singleton so dev HMR
   reloads do not double-load. Any multi-worker or serverless deployment silently
   corrupts data. This is a deployment constraint, not a preference.
2. **Allocation is read-modify-write.** Issue and PR numbers are per-repository counters.
   Safe with one writer; never safe with two.
3. **No indexes.** Filtering by state/label/assignee and sorting by `updated_at` are O(n)
   scans. Acceptable to ~10⁴ records per repository; not to 10⁷.
4. **Lost updates.** HTTP handlers interleave at `await` points even in one process. Every
   record carries a version counter and writes are compare-and-set.
5. **ETags are our job.** Clients send `If-None-Match`; we need a stable content hash per
   resource.

**Escape hatch, with a trigger rather than a vibe:** if a second process is ever needed,
or any single table exceeds ~100 000 records, replace the JSONL backend with SQLite
behind the *same* `Store` interface. SQLite is not "a full SQL database" in the dreaded
sense: no server, no daemon, one file, and `bun:sqlite` is built into the runtime. The
interface must therefore be clean from the first commit — no leaking of array scans into
callers.

### D8 — API-first, in three tiers

The web UI is a client of Korrekt's own API. It is built after the API, not before.

| Tier | Surface | Unlocks | Cost |
|---|---|---|---|
| 0 | Git smart HTTP + `authorize` | `git`, VS Code built-in SCM, `gh repo clone` | Enroute does it |
| 1 | REST subset under `/api/v3` | `gh auth`, `gh repo view/list/clone`, `gh api`, GitLens, scripts | Moderate |
| 2 | GraphQL subset under `/api/graphql` | `gh pr *`, `gh issue *`, VS Code GitHub Pull Requests extension | **Largest single item in the project** |

*Why tier 2 cannot be deferred into "nice to have":* `gh` implements pull requests and
issues over GraphQL, verified in `cli/cli`: `CreatePullRequest`,
`closePullRequest`, `reopenPullRequest`, `markPullRequestReadyForReview`,
`convertPullRequestToDraft`, `suggestedActors`, and PR listing are all GraphQL. Only
incidental operations such as `DELETE /repos/{o}/{r}/git/refs/heads/{b}` use REST.

*Consequences:*
- `gh` builds GraphQL queries dynamically from Go structs with aliases, fragments and
  variables, so query shape varies per command. Stubbed responses are impossible; a real
  schema and executor are required.
- Tier 2 is therefore a **schema-authoring** project. Use `graphql-js` and hand-write the
  types against GitHub's published public schema as the reference. Do not hand-roll a
  parser.
- Check in for a go/no-go after tier 1. Tier 1 already makes the repository half of the
  product usable with `gh`.

### D9 — Present as GitHub Enterprise Server

`https://HOST/api/v3/` for REST, `https://HOST/api/graphql` for GraphQL, `HOST` for Git.

*Why:* For any host that is not `github.com`, not `*.ghe.com`, and not `github.localhost`,
`gh` derives exactly those prefixes and hardcodes `https://`. Presenting as GHES also puts
`gh` on its older, simpler code paths — its source carries comments such as *"Use ID-based
mutation (requestReviews) for GHES compatibility"*.

*Consequences:*
- Emulating an older GHES is easier than emulating github.com. Choose a target GHES version
  and state it in the docs; clients gate features on it.
- `gh` reads `GH_ENTERPRISE_TOKEN` / `GITHUB_ENTERPRISE_TOKEN` for such a host — **not**
  `GH_TOKEN`. Scripts and CI must be told.
- Local development uses `github.localhost`, the only host `gh` will talk to over plain
  HTTP (see the checklist).

### D10 — A push may not create a repository

`authorize` returns `DENIAL_NOT_FOUND` for any repo key Korrekt does not know.

*Why:* With no `authorize` hook, Enroute treats the URL path minus `.git` as the repo key
and a push creates it. That default is incompatible with a permissioned product: anyone
who can reach the Git listener could mint repositories.

*Consequences:* Repository creation is an explicit Korrekt operation that calls
`CreateRepository`. The alternative — auto-create gated on a claim — remains available but
is deliberately not the default.

### D11 — Merges are commits Korrekt pushes; never `UpdateRefs`

Merge commits are constructed by Korrekt and delivered as a push, so `pre_receive` runs.

*Why:* `UpdateRefs` on the Enroute API does **not** run `pre_receive`; the docs are explicit
that there the caller is your own application. Merging by moving a ref over the API
therefore bypasses branch protection, review gates, and anything else implemented in the
hook. Enroute also creates no merge commits, so Korrekt must build them.

*Consequences:* Merge is the slow path — construct commit, push, wait for hooks — and that
is correct. Any "fast merge" shortcut is a policy hole by construction.

### D12 — Hooks are binary protobuf, verified against the configured URL

Route: `/api/enroute/hooks`. Body: raw bytes, once. Signature verified against the
authority and path of `hooks.endpoint_url`, not the arriving `Host`.

*Why:* The signature covers exactly the bytes that arrived, so any framework that parses
or re-encodes the body first breaks every call. And the reference implementation verifies
the *configured* URL, because that is what Enroute signed.

*Consequences:*
- Read the body once as bytes: `new Uint8Array(await req.arrayBuffer())` — the same call in
  `Bun.serve`, Hono and Next.js. Use those bytes for both the digest check and the protobuf
  decode. Never `req.json()`.
- With compose, `endpoint_url` is `http://app:3000/api/enroute/hooks`, so the verifier
  expects authority `app:3000`. Configure it through one env var and derive the expected
  authority from it.
- The route lives under `/api/` because a repository may be named `enroute`.
- The route must be excluded from any auth middleware; it is machine traffic carrying a
  signature, not a session.
- `post_receive` is best-effort and at-most-once. Anything whose correctness depends on
  being told (CI status, mirrors) needs its own record and reconciliation, not the hook.

### D13 — Hook signing key from the Enroute-managed volume in dev, operator-supplied in prod

Dev: Enroute generates `hooks-signing-key.pem` / `.pub.pem` into its data volume on first
run with `--hooks`; Korrekt reads the public key from there. Prod: an operator-supplied
key, injected as a secret.

*Why:* The key must exist for Phase 1 to work at all, which is why the original plan's
"proper secret management" in Phase 7 was too late.

### D14 — Bun is the JavaScript toolchain

Bun replaces Node, npm, Jest and the assembled toolchain. `oven/bun:1` is the base image.
One tool installs, runs, tests and bundles.

*Why:* The host already runs Bun 1.4.4, and its `node`/`npm` are Bun shims — so the earlier
plan to "install inside a Node container to escape the shims" was working around a
non-problem. Naming Bun explicitly removes an ambiguity rather than adding a dependency:
TypeScript executes without a build step, `bun test` is Jest-compatible (which is what the
security-critical hook-handler tests need), and `bun.lock` is text, so it reviews like
source.

*Consequences:*
- Prefer `oven/bun:1` (Debian) over `oven/bun:1-alpine`. Both resolve; Alpine needs care
  with native modules. Switch only if image size becomes a real problem.
- Build with `bun install --frozen-lockfile`. `bun.lock` is committed; `node_modules` is not.
- No `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock`. One lockfile, or the toolchain
  is not standardised.
- **Next.js requires `bun --bun`.** `bun run dev` executes Next's CLI, whose shebang is
  `#!/usr/bin/env node`, which lands on Node. Scripts must read `bun --bun next dev`,
  `bun --bun next build`, `bun --bun next start` to actually get Bun's runtime. This is the
  single most common way a "Bun project" silently becomes a Node project.

### D15 — Hono on Bun for the application service

Four hook routes, a token minter, and the REST/GraphQL surfaces run on Hono, served by
`Bun.serve` as one process.

*Why:* Phase 0–1 is entirely API. Hono's handlers take and return standard `Request` and
`Response`, which is the vocabulary every Enroute and GitHub reference already uses, so the
framework disappears behind the protocol work. There is no build step, no server/client
component distinction, and no routing convention to learn — which matters because the
operator has used neither Hono nor Next.js. Next.js would mean learning React and a build
pipeline in order to write four `POST` handlers, while its deployment model invites the
multi-worker setup D7 forbids.

*Consequences:*
- Hono is the only runtime dependency at the start. `bun:sqlite`, `Bun.file` and `Bun.serve`
  cover persistence and serving without packages.
- No `--bun` prefix footgun: `bun src/index.ts` is the server, with no framework CLI in
  between.
- The UI landed in this process as server-rendered Hono JSX (D22), so there is no second
  service; a client-side app later would consume the same API rather than reshaping this
  process.
- `app.fetch` is the single entry point, so the whole HTTP surface is testable through
  `app.request(...)` without binding a port.

### D16 — The Enroute API client is hand-rolled on `node:http2`

Korrekt talks to Enroute's gRPC API through its own client: an HTTP/2 request, a 5-byte
length-prefixed message frame, `grpc-status` and `grpc-message` trailers, and the protobuf
codec already in `src/enroute/hooks/wire.ts`.

*Why:* Bun ships no gRPC client. A unary gRPC call is an HTTP/2 POST with a framed body
and its status in trailers — small enough to own, and the genuinely hard part (protobuf)
is already written and tested here. The alternative, `@grpc/grpc-js`, is a large
dependency that would double the install for a protocol expressible in a few hundred
lines. Bun's `node:http2` client exists; verified by opening a connection.

*Consequences:*
- We own framing, deadlines, status mapping, and — when a call needs it — server streaming.
  A spike must cover those before REST tier 1 depends on them.
- No reflection-based discovery. Field numbers come from `proto/`, vendored from the same
  tag as the container image.
- Every new RPC is a small explicit addition rather than generated code.
- This decision also unblocks D10: knowing whether a repository exists requires the API.

### D17 — Tier 2 (GraphQL) is in scope

`gh pr` and `gh issue` — and therefore the VS Code pull-request extension — are GraphQL
clients. Committing to them means committing to a GraphQL endpoint, not only REST.

*Why:* The goal is tool parity. A host that `gh` can clone from but cannot open a pull
request against is not a Forgejo replacement.

*Consequences:*
- A real executor plus a hand-written subset of GitHub's schema. `gh` builds queries
  dynamically from Go structs, so responses cannot be stubbed.
- Sequencing: it lands after the REST tier, and after pull requests and issues exist as
  data. Writing the schema first would mean specifying an API for features that are absent.
- It remains the largest single work item in the project.

### D18 — The product target is a Forgejo replacement

Scope is a complete forge: repository management, browsing, issues, pull requests,
reviews, labels, milestones, notifications, organisations, search, releases, webhooks,
administration and backups.

*Why:* This is the stated goal, and it changes the shape of the work. A Git host with an
API is a few weeks; parity with a mature product is a long project. Naming that plainly is
better than discovering it six months in.

*Consequences:*
- `docs/0002-roadmap.md` owns the parity matrix and the phase ordering. It is the
  authoritative list of what "done" means.
- Some Forgejo features are out of reach on this substrate and must be documented as
  divergences rather than quietly missing: **SSH transport** (Enroute serves smart HTTP
  only) and **Git LFS** (Enroute has no LFS).
- D7's persistence choice will be tested at this scale. Its trigger — a second process, or
  100k records in one table — should be expected to fire sometime around issues and pull
  requests, and the `Store` interface exists so that it fires cheaply.

### D19 — The UI looks like GitHub and consumes the public API

The web UI is a client of `/api/v3` and `/api/graphql`, exactly as `gh` is: same routes,
same auth, same serialisation.

*Why:* Two implementations of one rule drift apart. If the UI can only do what the API can
do, then a working UI feature is proof that the API works — which is the requirement that
made this project interesting in the first place.

*Consequences:*
- No privileged server-side shortcuts into storage. Where the UI needs data, the API gains
  an endpoint.
- Visual and behavioural target is GitHub: repository header with tabs, file browser with a
  sticky path bar, commit list and diff views, issue list with label chips, pull request
  conversation beside its diff.
- The rendering approach is server-rendered Hono JSX in the app process (D22), not a
  client-side app and not a build step.
- Consequence worth stating: the UI is built *after* the API for each feature, so there is
  a visible delay between "the API supports it" and "you can click on it".

### D20 — No SSH and no Git LFS, by decision

Neither is a gap waiting to be filled. Git LFS is out of scope because Enroute has no LFS;
SSH is out of scope because D1 chose HTTPS-only. Both are permanent product decisions as
of 2026-11-19.

*Why:* A substitute for a mature product is judged by what it does, and an unexplained
absence reads as a bug. Recording the exclusions as decisions keeps the parity matrix in
`docs/0002-roadmap.md` honest, and stops future work from treating them as unclaimed
backlog.

*Consequences:*
- Both appear in the divergence list and in the README.
- If a repository needs LFS, or a workflow needs `git@`, Korrekt is the wrong tool. That is
  a routing decision for whoever operates it, not something to work around.
- Reopening either needs a new decision in this document, not a ticket.

### D21 — Merge is a squash commit built by `CommitService`

Every merge is a new single-parent commit created with `CommitService.CreateCommit`, whose
tree is exactly the reviewed head's tree. A pull request may land only when the target tip
is an ancestor of the head; otherwise the contributor updates the branch and pushes again.
There are no true merge commits and no rebase merge strategy.

*Why:* Enroute makes no merge commit and cannot create a Git object outside a packfile.
D11 says a merge must not be an `UpdateRefs`, and AGENTS.md forbids implementing the Git
wire protocol. Squash through `CreateCommit` is the only shape that satisfies all three.
It also keeps the trunk linear, so what was reviewed is what landed.

*Consequences:*
- The target must be an ancestor of the head. A stale branch is refused with "update the
  branch and push again", not silently rebased.
- The squash must preserve file modes, which the diff API does not carry. Korrekt reads the
  raw tree objects and parses Git's tree entry format for modes. That is object-format
  parsing, not wire protocol.
- `CreateCommit` runs no `pre_receive`, because the caller is the application. The merge
  endpoint therefore runs the same policy checks itself before calling; a merge never
  bypasses a rule a push would meet.
- `UpdateRefs` remains for branch deletion, tag creation and temporary refs only. It is
  never the operation that lands a change.
- The roadmap's "merge / squash / rebase" row becomes "squash only"; a true merge commit
  would need a separate worker with a checkout and is a new decision.

### D22 — The UI is server-rendered Hono JSX

Pages are Hono JSX rendered in the app process. There is no build step, no client
framework, and no separate web service. Pages obtain data by calling the public REST
handlers in-process with the user's session cookie; no page reads the store directly.

*Why:* It fits D14 and D15, keeps `bun src/index.ts` the only runtime, and makes D19
enforceable: a page can only show what the API can answer.

*Consequences:*
- `tsconfig` uses `jsx: "react-jsx"` with `jsxImportSource: "hono/jsx"`.
- A client-side app remains possible later; it would consume the same API.
- `Bun.markdown` passes raw HTML through, so rendered user content is escaped first and the
  output is allowlisted. No user-supplied HTML reaches a page.
- Interactivity is forms and redirects first. JavaScript enhancement is optional and may
  never become required for reading or writing.

### D23 — Emulate GitHub Enterprise Server 3.13

`/meta` reports `3.13.0`, and features gate on that version. `gh` reads it to choose its
GHES paths.

*Why:* Emulating a pinned GHES is easier than emulating `github.com`, whose surface moves.
Clients gate features on the reported version, so an unpinned value would make behaviour
unreproducible.

*Consequences:* A `gh` release that needs a newer GHES feature will not get it until the
target moves. Moving the target is a decision with a compatibility test, not a constant
edit.

### D24 — Tokens carry a `jti`; revocation is the only stored token state

Minted tokens carry a random `jti` and `iat`. The token itself is never stored. Revoking a
token appends its `jti` to `data/revocations.jsonl`; verification checks that list.

*Why:* D4 accepts that a stateless token cannot be individually revoked without a list.
Adding the list now, before a second person uses the deployment, closes the revocation
question without turning tokens into rows to synchronise.

*Consequences:* Tokens minted before this decision have no `jti` and cannot be revoked
individually; they expire. Rotating the secret still revokes everything. Expired revocations
are pruned at boot.

### D25 — Organisations are claims-only

An owner namespace exists while a `korrekt:<owner>:read|write` group exists. Korrekt stores
no organisation or team records, and cannot list members of one.

*Why:* D5 makes access a function of claims. Storing orgs would create a second authority
for who belongs, which D3 already rejected for users.

*Consequences:* `/orgs/{org}` is synthesized from the caller's claims. Org membership
listings are absent rather than guessed, and `gh` commands that require them fail legibly.
Adding stored teams later is a new decision.

### D26 — Notifications are in-app only

Notifications are records in the store, shown in the UI and served by REST. No email is
sent.

*Why:* Email needs an SMTP story and a delivery guarantee nobody has scoped. An in-app
record is useful and testable immediately.

*Consequences:* Email stays open. Anything whose correctness depends on a person being told
needs its own record, exactly as `post_receive` does.

*Revising:* D37 adds opt-in email delivered from a queue, so the in-app record is now the
always-present half rather than the whole feature.

### D27 — Search scans the projection

Repository, issue and pull-request search is an in-process scan with GitHub-style
qualifiers. It is O(n) per query and honest about it.

*Why:* It needs no index and no second process, and the datasets are small until D7's
trigger fires. FTS5 is the likely companion to the SQLite backend.

*Consequences:* Code search is path-and-content scanning with caps, not an index. When the
D7 trigger fires, search moves to SQLite FTS5 behind the same API.

### D28 — Review data lives on the app's data volume

`data/` is a compose volume containing every JSONL log, snapshot, asset and the writer lock.
Backup archives it; restore writes it into an empty directory.

*Why:* The object store Enroute uses is not a general-purpose file store, and the volume is
the simplest thing that survives a container. Backup is a rehearsed operation, not a copy
nobody has restored.

*Consequences:* A deployment that loses the volume loses review state but not repositories
or refs. Backup and restore are part of Phase 9's exit, not an afterthought.

### D29 — Webhook delivery is best effort and signed

Webhooks are repository records with a URL, an event filter and an optional signing
secret. Delivery happens after the mutation, is bounded by a timeout, and is recorded
for inspection and redelivery. The secret is encrypted with a key derived from the
session secret, because the HMAC needs the plaintext on every delivery.

*Why:* A slow subscriber must not make a push or an issue edit slow, and a delivery
that failed must be inspectable. The signature is what lets a receiver trust the body.

*Consequences:* Delivery is at-most-once per attempt; there is no retry scheduler. The
last 50 attempts per webhook are kept. Targets that resolve to loopback or private
ranges are refused unless the operator opts in, and redirects are not followed.

### D30 — The merge queue is in-process and revalidates

Enqueueing records the pull request, the head it saw and the base ref. A single worker
loop merges entries in order, rereading the pull request and protection rules
immediately before each squash merge. A changed head fails the entry.

*Why:* A queue that trusts the state it saw at enqueue time would merge a commit nobody
reviewed. A second process would duplicate the worker and violate D7.

*Consequences:* Queued entries resume after a restart. There is no cross-process lock,
no distributed queue and no scheduled retry; a failed entry must be enqueued again.

### D31 — Public means anyone, including anonymous callers

A public repository may be read by anyone: a caller with a valid token, whether or not any
`korrekt:<owner>:read` group names them, and a caller with no credential at all. Clone and
fetch over HTTPS work without a token, and a signed-out visitor can read the repository,
its code, commits, issues and pull requests in the browser.

*Why:* a forge whose public repositories require an account is not a forge. `git clone` of
an open project is the first thing anyone tries, and a 401 there ends the evaluation.

*Consequences:* `authorize` grants `ACCESS_READ` on a public key with no credential, with
the actor `anonymous`; a write still needs a token, so nothing anonymous reaches
`pre_receive`. `visible_refs` already hides only internal refs, so an anonymous clone sees
the same branches as a member. In the API, `GET` under `/repos/{owner}/{repo}` and
`GET /repositories` answer without a credential and every other route answers 401; the
public listing never includes a private repository, whatever groups the caller holds. In
the browser, read pages render for a signed-out visitor and the write controls disappear.

A private repository without a credential is challenged with `WWW-Authenticate`, not
answered 404. Enroute's own pattern recommends one `DENIAL_NOT_FOUND` for both "no such
repository" and "not yours", which hides existence but leaves a person with a valid token
stuck: `git` only prompts for a credential when it sees a challenge. We take the prompting
behaviour GitHub has, and the trade-off with it: a private key answers the same way as a
missing one, so the challenge discloses nothing either.

### D32 — Groups and teams are stored; claims remain the permission

A group is one top-level namespace — an organisation, and never a sub-group. A team belongs
to exactly one group and carries a member list and maintainers. Administering a group still
requires `korrekt:<group>:write` or `korrekt:admin` (D5); team membership routes reviews
and never grants repository access on its own.

*Why:* "one reviewer from Team A and one from Team B" needs a named set of people, and the
identity provider should not have to model review routing. Keeping authorization in claims
means there is still exactly one place that decides access.

*Consequences:* `TeamRecord.members` is a policy input for merge approval (D33), not an
access-control list; a team with no maintainers still merges nothing. Deleting a team that
a rule names blocks that merge rather than passing it. `/user/orgs` lists the groups the
caller's claims name, the groups the caller's teams belong to, and every group that owns a
public repository. A group key is a single path segment, so sub-groups are impossible by
construction rather than by convention.

### D33 — Review requirements are additive, and fail closed

A protection rule keeps `requiredApprovals` (GitHub's `required_approving_review_count`)
and gains `approvalRules`: each entry is "at least N approvals from members of any of these
teams". Every rule must be satisfied on top of the flat count, and a rule naming a team
that no longer exists blocks the merge and says so.

*Why:* "one from Team A and one from Team B" is the review policy real teams ask for, and
putting it behind a paid tier is a business decision this project does not make.

*Consequences:* one implementation, `src/policy/approvals.ts`, is used by the REST merge,
the merge queue and GraphQL's `mergeStateStatus`, so a queue recheck can never disagree
with the button. Approvals are distinct people, the author never counts, and a stale review
counts only when the rule does not dismiss stale approvals. The requirements ride on the
pull request's merge status as a Korrekt extension, which is what the merge box shows.
Saving a rule that names an unknown team is refused, because storing it would block every
merge on that branch later.

### D34 — The CLI signs in through the OAuth device flow

The host serves `POST /login/device/code`, the verification page at `/login/device`, and
`POST /login/oauth/access_token` — the three things `gh auth login --hostname` speaks to a
GHES instance. A signed-in person approves a short code; the client polls and receives an
ordinary access token (D4) carrying the approver's groups.

*Why:* pasting a token is a step on-premises users should never have to take, and "a GHES
replacement" is only true if the CLI's own sign-in works against it.

*Consequences:* the device record is the whole state — a 15-minute code, a 5-second poll
interval, and a token minted from the approving session. An unknown or unapproved code
answers `invalid_grant` / `authorization_pending` and issues nothing; a denied one answers
`access_denied`. The token is returned idempotently until the record expires, so a dropped
response does not brick a login, and only the client holding the device code can ask.
Revocation is the same `jti` list as every other token (D24).

### D35 — The audit log is append-only, and a failed write never fails the request

Every mutating action writes one `AuditRecord` through a single `recordAudit` helper: who,
what, to what, from which address, with a small map of primitives as detail. Records are
never rewritten and never deleted, and a key whose name looks like a credential is dropped
before it is stored.

*Why:* a self-hosted forge that cannot answer "who deleted the repository" is not
installable in the places that care about that question, and the answer has to be
trustworthy rather than reconstructed from webhook deliveries.

*Consequences:* the record is evidence, so it is append-only and carries the client address
as the proxy reported it (`X-Forwarded-For`), absent rather than guessed when there is no
proxy. Writing an audit record is the one store write that must not be able to fail a
request: an I/O failure is logged, counted as `korrekt_audit_write_failures_total`, and the
mutation the person asked for still stands — fail-closed here would turn a full disk into an
outage and would still not have recorded anything. Merges are recorded inside
`mergePullRequest`, where REST, GraphQL and the merge queue converge, so a merge cannot be
missed or double-counted. Reads are filtered views over the same bucket
(`GET /admin/audit`, `GET /orgs/:org/audit-log`), exportable as JSONL-shaped JSON or CSV.

### D36 — A group says where its membership comes from, and one module answers access

Every access question is answered by `src/policy/access.ts`. A group record carries
`membershipSource`: `idp` (the default, and what D5 describes — claims are the permission)
or `korrekt`, where the stored roster is the permission and the claims for that group are
ignored, including an empty list. A namespace that claims name and the store has never seen
stays claim-based, so upgrading changes nobody's access. Resolution reads the store, so the
token's snapshot stops being the final word.

*Why:* the product must work with no identity provider at all, and with one that sends no
groups. "Access is a function of claims" makes both impossible: there is nothing to
administer and nobody to add. It also means removing someone from a group takes effect on
their next request rather than when their token expires.

*Consequences:* there is exactly one evaluator, used by REST, GraphQL, the web layer and
the `authorize` hook, and its answer is computed once per request (the hook receives a
resolver through `AuthorizeDeps.accessFor`). A new group defaults to the source the
deployment can actually honour: `idp` when an issuer is configured, `korrekt` when not.
Switching to `korrekt` seeds `admins` with the person switching, and the last admin cannot
be removed — a group nobody can administer is a trap, not a control. Roster writes on an
IdP-managed group answer 409 with the reason, because silently doing nothing would be a
lie. First sign-in writes a `UserRecord`, which is what a roster picker and an audit actor
need to name someone.

Team grants (D32's teams, now with repositories) are resolved in the same pass and are
**additive by construction**: a grant names one repository and one permission, and adds it
to the person's set. Nothing in a grant can revoke access the group already gave, because
an access model whose rules can both grant and take away is one where a single mistake
locks somebody out of their own work. Team membership is Korrekt-managed, never the IdP's,
so a grant is a thing this deployment fully controls.

### D37 — Email is a queue drained by the writer, and a development sink ships with it

`KORREKT_SMTP_URL` turns on outbound mail. Notifications then do two things: an in-app
record, always, and an email record queued in the `outbox` bucket, drained on a timer by
the single writer. The SMTP client is `node:net`/`node:tls` speaking EHLO, optional
STARTTLS, optional AUTH, MAIL, RCPT, DATA — no dependency, because a mail relay is not a
reason to add one.

*Why:* a relay that is down must delay notifications, never fail the comment that caused
one, and a route that waits on a socket is a route that times out on a slow relay. A queue
makes both true. Shipping a sink (`bun run mail`, SMTP on 2525, viewer on 8025) is what
makes the feature testable without an inbox or a third party.

*Consequences:* email is off until a person opts in, and then per reason; the address comes
from the profile row written at first sign-in, never guessed from a login. Retries are
bounded (five attempts, exponential to an hour) and a 5xx is never retried — the relay said
never, and a queue that keeps asking never drains. The sink listens on loopback unless
told otherwise, because a sink that accepts mail from the network is a relay. Port 25 is
never used: it needs root and is usually the workstation's own MTA. `/admin/mail` is the
delivery log an operator actually asks questions of.

### D38 — The forge owns the result; runners are clients, and there is one merge gate

Korrekt stores check runs and commit statuses and decides what they mean for a merge.
Runners authenticate with an ordinary token that may write the repository, report over
`POST /check-runs` and `POST /statuses/:sha`, and never touch the data directory — so the
single-writer rule still holds: a runner is a second process but not a second writer, and
D7's trigger does not fire.

*Why:* "no built-in CI" is not the same as "no CI story". A forge that can show whether a
commit passed, block a merge on it, and let any runner report it is the thing an external
pipeline needs; running build code inside the forge is a different product with a much
worse blast radius.

*Consequences:* a required check with no result at all **blocks**, because silence is the
failure mode a required check exists to prevent, and the gate reads the branch's real tip
rather than the pull record, because a push the hook has not seen yet would otherwise merge
on an old green build. The rollup has two shapes (`CheckRun` and `StatusContext`) because
GitHub has two, and the latest result per context decides. One lesson is recorded here
because it was a real bypass: the GraphQL merge used to re-implement the gate and checked
approvals but not status checks, so the same rule bound REST callers and not GraphQL ones.
Merges now go through one function, and a new gate cannot be added to one dialect only.

### D39 — Korrekt reads one pipeline format first, and it is not GitHub's

`.korrekt/ci.yml` is the native pipeline: jobs with an image, steps, `needs`, `env`,
`timeout` and `artifacts`. It is read from the commit being tested, so a run always
describes the pipeline that shipped with the code. `.github/workflows` is not read by the
forge; it is translated or executed by a client later, where its semantics can be
implemented honestly instead of partially.

*Why:* GitHub Actions is not a YAML schema, it is an expression language, a marketplace of
`uses:` actions, a service-container model, a matrix expander and a cache protocol. A
half-implementation of it is worse than none: it accepts people's workflows and then fails
them on the third step for a reason they cannot diagnose. A small format that Korrekt owns
can be complete.

*Consequences:* the parser refuses unknown keys **by name**, so a typo is an error at
trigger time rather than a silently ignored step, and it validates `needs` (exists, no
cycles) before a run starts. Jobs are independent containers; there is no shared workspace
between jobs, so a pipeline that needs an artifact has to declare one — the honest shape
for a scheduler that may run each job on a different machine.

### D40 — There is no GitLab API, and no `glab`

Korrekt is not a GitLab drop-in. `/api/v4`, `glab`, and the GitLab pipeline schema are out
of scope, permanently. GitHub compatibility (REST, GraphQL, `gh`) is the product.

*Why:* two compatibility surfaces mean twice the gates, twice the failure modes, and two
answers to "who merged this". The audience moving off GitLab is moving to a forge their
existing `gh`, editor and scripts already speak.

*Consequences:* a GitLab-shaped pipeline can still **run**, because a client may translate
it (D39), but nothing GitLab-branded is served or promised. The roadmap lists the gap
rather than hiding it.

### D41 — Jobs are leased, workers are disposable, and Korrekt ships its own runner

The forge stores runs and jobs. A worker leases one job at a time over
`POST /repos/:o/:r/runner/lease`, renews the lease with a heartbeat, streams log chunks,
and reports a result. A lease that expires is re-queued, up to three attempts. The worker
does not need to be Korrekt's: the protocol is four endpoints and a token.

*Why:* the forge must not run build code — a pipeline is untrusted input, and the process
that holds the data directory (D7) is the worst possible place to evaluate it. Leases
rather than a queue daemon mean nothing new to operate, and a worker that dies does not
take a job with it.

*Consequences:* `bun run runner` is a Docker executor with `--ephemeral`, which claims one
job and exits — that is the unit an autoscaler scales, so Korrekt does not need a cloud
driver, only a machine image. A worker's credential is scoped to one repository and cannot
push (D43). Lease ownership is checked against the **account** that leased the job, not the
name the worker chose for itself, because a self-assigned name is not a credential.

### D42 — A group hook is the repository hook, fanned out by owner

A webhook can be set on a group. It receives the events of every repository the group owns,
with `organization` added to the payload and `organization` as the installation target. It
is the same delivery machinery: same signing scheme, same headers, same delivery log, same
retry-free best-effort semantics.

*Why:* a group with thirty repositories otherwise needs thirty hooks pointing at one URL,
and the person who has to update that URL has to find all thirty. Installing restrictions
where the repositories are grouped is the only shape that scales past a handful.

*Consequences:* delivery records for a group hook live in a global bucket, because there is
no single repository to file them under; the log is capped per hook like the repository
one. Only a group admin may install, edit or delete one — a hook can post a group's events
anywhere, which is an administrative decision. A repository hook and a group hook both
receive the same event, which is correct rather than duplicated: they are two different
subscribers and the payloads differ by `organization`. Nothing can make a group hook
observe a repository the group does not own, because the fan-out is keyed on the owner
prefix, not on a list that could drift.

### D43 — A runner credential is scoped to one repository and cannot push

A pipeline worker authenticates with a token that names one repository in a `runner` claim
and grants nothing else. It may read that repository so it can clone it, and it may lease,
heartbeat, log and complete that repository's jobs; every other route refuses it and every
push is refused. An ordinary token is unaffected — this is a separate kind of credential,
not a weaker one.

*Why:* the lease API needs one repository and a job report, and a worker today holds an
ordinary write token, so a compromised build machine can rewrite the source it is testing.
A credential that can do more than its job is a credential that will eventually be stolen
with more. D41 made workers disposable; this makes them disposable *and* harmless.

*Consequences:* the authorize hook already knows the intent — `receive-pack` pushes,
`upload-pack` reads — so the rule is "a runner token may `upload-pack` its own repository
and nothing else". A runner token is not a person: no groups, no notifications, no web
sign-in, and it appears in no member list. Revocation is the same `jti` list as any token
(D24). Minting is per machine, not per fleet, so a retired worker's credential dies with
it, and the development fallback that mints from `KORREKT_TOKEN_SECRET` is development only
— production sets `KORREKT_RUNNER_TOKEN` (docs/0006-ci.md).

### D44 — Mirroring is pull-only, and policy runs before the fetch

`SyncService.FetchFromRemote` makes local refs match a remote and runs no hooks, exactly
like `UpdateRefs`. It is therefore not an untrusted write and may not be treated as one: the
fetch is an administrative action Korrekt performs after checking that the caller may
administer the repository, and it is recorded like any other.

A mirrored repository is read-only for clients. The remote is the source of truth, and a
push to a mirrored branch is refused with a message naming the upstream instead of being
accepted and silently discarded by the next fetch.

*Why:* a mirror that clients can also push to is two writers on one ref, and because a
remote move need not be a fast-forward, the next fetch would rewind the branch and lose
those commits with no record of where they went. Refusing the push says what happened; the
alternative deletes work quietly.

*Consequences:* the fetch runs from the writer's timer (D7, D12), one in-flight fetch per
repository and never two concurrently. A ref Enroute rejects is reported with its message
rather than failing the whole mirror, because a mirror that stops on one bad ref stays
stale forever. Upstream credentials are stored in the record and never returned by the API
— `has_credentials: true` is the only signal. `git.allow_private_remotes` stays `false`, so
pointing at a private address is an operator's explicit configuration; a fork's copy (D46)
needs the same switch, and for the same reason. Push mirroring and per-branch direction are a
second decision, not a flag.

### D45 — No wiki, no package registry

Korrekt implements no wiki, no package registry, and no project-scoped tool beyond what
`git` and `gh` reach: code, review, checks, releases, notifications, hooks, pipeline runs.

*Why:* each of those is a separate product with its own storage, permissions and clients.
A wiki that `gh` cannot read and no editor opens is a menu entry that costs more than it
earns, and a package registry is a second storage layer with its own retention and
authentication story. Forgejo parity is a matrix used to decide what to build, not an
obligation to fill every cell.

*Consequences:* the UI does not link them and the parity matrix records the omission with
this decision, so nobody re-litigates it by accident. A project that needs a wiki runs one
beside Korrekt and links it. Reversing this is a new decision with its own storage story.

### D46 — A fork is filled by fetching from this deployment's own Git listener

Enroute has no repository-copy call, so a fork is created empty and then filled the only way
the substrate allows: Korrekt asks Enroute to `FetchFromRemote` the parent from this
deployment's own Git endpoint — `http://enroute:8080/<key>.git`, the address the app already
knows — with a credential Korrekt mints for that one copy and discards. The request answers
only after the copy, so `gh repo fork --clone` produces a working copy rather than an empty
working tree.

*Why:* a fork that starts empty puts the parent's whole history through a laptop when the
contributor pushes, which is the work a fork exists to avoid, and `gh repo fork --clone`
then reports success on a clone with nothing in it. The substrate can already do the copy:
it is the fetch a mirror performs (D44), and the only thing missing is a credential, which
Korrekt is the only party that can mint.

*Consequences:* the copy needs Enroute's `git.allow_private_remotes`, because the fetch dials
a private address over plain HTTP. That is an operator's switch and not Korrekt's: it is the
same switch mirroring a private upstream needs, `enroute dev` writes it into the
configuration it generates, and a deployment that leaves it off gets a legible failure
instead of a silently empty fork. The credential is D43's runner claim for the parent — one
repository, read-only, refused on every write and on every REST route — minted per copy, used
once, and never written to the repository record or the log. A copy that fails fails the
request: the repository exists and is empty, and a 201 with a warning field would reach
nobody, because `gh` discards fields it does not know. Repeating the fork request finishes
the copy, and it is allowed only while the fork holds no refs, because the fetch makes refs
*match* the parent and would otherwise rewind a branch its owner had pushed.

A fork copies **refs, and only refs**. The parent's issues, labels, milestones, hooks and
review state stay with the parent: a fork that carried them would be a second copy of a
review history that can never be reconciled with the parent's, and the first pull request
from the fork would cite issues the parent does not have.

### D47 — Enroute is a dependency, not a fork

The engine stays upstream and pinned to a tag. Korrekt does not vendor, patch or fork
Enroute, even though Apache-2.0 would allow it.

*Why:* the licence is not the constraint; the maintenance is. Enroute is ~51 000 lines of
Rust — `compute` alone is 30 000, including `upload_pack`/`receive_pack` — plus a Raft
implementation and a storage format that its own limitations page says may change in any
`0.x` release and may not read what an earlier one wrote. A fork means owning the Git wire
protocol, which this repository forbids on every other page, and owning it against a project
that replaced its consensus layer in 0.4.0 and shipped 0.4.1 days later. Our three pain
points — no way to move HEAD after creation, no repository copy, no garbage collection —
would cost a few hundred lines to fix in a fork and would then have to be rebased onto
every release of a moving distributed database.

*Consequences:* the two workarounds stand as recorded: D46 fills a fork with a fetch, and a
mirror adopts the upstream's branch and recreates the repository once so HEAD matches
(`src/api/v3/mirror.ts`). If those start causing incidents, the escape hatch is a **patch
series** applied against the pinned tag at image build — attribution kept, divergence
written down, droppable when upstream adds the calls — not an in-tree fork. And because the
engine is behind one 15-method interface (`src/enroute/api/client.ts`), the alternative is
to replace it rather than fork it: plain `git` behind `git-http-backend` is the candidate
that needs no protocol work at all and would give us `symbolic-ref`, a local copy and
`git gc` for free, at the cost of operating disks instead of a bucket.

### D48 — The interface is one ruler, one scale, one set of colour roles

Every page is built from a 4px spacing scale, a seven-step type ladder and colour tokens with
one job each. A measurement that separates two things is a token, not a number. The stylesheet
carried 31 spacing sizes, 25 font sizes and 48 colour literals outside `:root`; that is what
made the padding look arbitrary, because it was.

*Why:* the numbers were not individually wrong, they were unreconciled. `.site-header` and
`.site-footer` each invented their own inline padding while `.page` centred an 80rem column,
so at 1440px the logo sat at x=24 and the content at x=104. Two rails disagreed by 3rem, so
switching Code to Issues moved the content edge by 48px. One yellow did six jobs — primary
action, current selection, focus, warning, decoration, identity — and in dark mode
`--warning` was literally `--brand`. None of these are visible in a diff; all of them are
visible on the page.

*Consequences:* `app.css` opens with the tokens and nothing in it should hard-code a colour,
a font size or a gap. The spacing scale is 2/4/8/12/16/20/24/32/48; a value off the scale is
an offset, not a gap (the `:target` scroll margin is the one exception and says so). The type
ladder is 40/28/22/17/15/13/12 with mono as a family, not a rank: `code` keeps its 14px
optical size instead of following the UI ladder down. A fill token ships with its foreground
(`--info-fill` with `--on-fill`) so a fill is never reused as ink; `--accent` is an ink and
must clear 4.5:1 on `--bg`, `--surface` and `--surface-2`. `--brand` means primary action and
current selection, never decoration and never warning. The masthead is dark in both schemes
and uses its own `--chrome-*` scale for that reason.

The measured seed of this decision is the review in the session record: three left edges on
one screen, 112px of dead space above the footer, a 4px rule under every tab bar, and six
contrast pairs below WCAG in use. Phases that follow from it (rows over cards, the file tree
on the repository landing page, sub-tabs on a pull request) are layout work under this rule,
not new decisions.

### D49 — The header is two rows and its sections are a tree

The masthead is two rows: identity and search, then the product's sections. A section is
declared once, in one list, and marked current by the renderer from the request path, so no
page decides where it is. The account, the create menu and the theme toggle stay on the first
row; anything that belongs to a setting or to one repository is not a section.

*Why:* one row put "Issues", "Pull requests" and "Groups" between a search field and an
avatar, where they read as links competing for space rather than as places. "Access tokens"
had reached the same row because a link added where it fits has no reason to be refused, and
nothing in the markup could tell it apart from a product section. Two rows give the sections a
44px target each and a 2px marker, and the marker is now the page's job to forget rather than
the shell's to guess.

*Consequences:* the header is 113px and that number is `--header-h`, the only place it is
written; the sticky rail, the issue sidebar and `scroll-margin-top` all read it. The sections
list is the product's whole top level: Issues, Pull requests, Repositories, Groups,
Notifications, and Admin only for an instance administrator — a door that opens onto a 403 is
not navigation. The shell needs to know who the viewer is before any route decides what to
render, so the session is read once per request and cached against the `Request`; routes keep
asking `sessionClaims` and get the same answer without a second cryptographic verify.


### D50 — Avatars are generated from the login

A person has a face whether or not they uploaded one: `/avatars/:login` computes an SVG
from the handle. FNV-1a seeds a mulberry32 stream; one of twelve flat colour pairs is drawn;
then one of five parameter families is drawn, and a closed Gielis superformula curve is
built in that family — plain carve, many petals, sharp, soft lobes, or double carve. The
curve is drawn once in the foreground and cut one or two times by rotated copies in the
background colour. An uploaded avatar still wins: the same route serves the stored bytes
when there are any.

*Why:* the first fallback was a solid hue with an initial, which reads as a placeholder and
makes a list of collaborators look like a list of failures. The second was a sunflower
spiral of circles, which read as a diagram at 160px and as a smudge at 24px. One
superformula envelope fixed the smudge but made every face a variation of one silhouette;
five envelopes give a field range without any of them collapsing into a disc.

*Consequences:* two colours, flat, no gradient, no text, and nothing from the login is
interpolated into the markup — the handle only reaches the seed, so there is no string to
escape in an SVG response. Determinism is a contract: the same login must give the same
face in every process, because these are never stored. Each family is gated on radial
spread, rejecting both the near-circle and the spider-leg extremes; without that gate the
generator drifts toward discs at random. There is no core and no ring: the carved copies
are the whole composition. The mock framework carries the same algorithm in
`docs/design/mocks/avatars/avatar-systems.js`; a mock that disagreed with the product would
be worse than none.

### D51 — The console is a view, and every page can have it

Issues and pull requests render two ways from one route: the page view and
`?view=console`. The console is three panes — a navigation rail, the records, the selected
record — over a 26px status line, with the page container dropping its max width and its
padding so the panes reach the viewport. Selection is `?selected=<number>`: the list stays
on screen, the right pane is the record, and the URL is the whole state.

*Why:* the page view is good for reading one thing; it is poor for working through thirty.
Jumping to a detail page to read a title, coming back, losing the scroll position — that is
the cost the console removes. The earlier attempt at a "console" was a wide table and then a
web IDE; both missed the point. What makes it a console is that the sidebars and the bottom
bar stay put while the middle changes.

*Consequences:* the view must work without JavaScript, so selection cannot be client state.
Every list that grows a console needs a stable identifier in the URL and a cheap detail read;
the route is allowed one extra API call for the selected record. The sidebar is navigation,
not decoration, so it is the same rail component on every console page. Under 75rem the
right pane drops and under 54rem the rail drops — the console becomes the page view rather
than a squeezed imitation of itself. The masthead stays black in both themes and the current
marker is an ink underline, because yellow on white is 1.26:1 and an indicator cannot be a
lucky guess.

The command palette is part of the same decision. `Ctrl/⌘ K` or `/` opens one overlay on
every page; the markup is server-rendered and the filter is local, so it opens instantly and
survives a slow API. It is navigation and actions, not search-as-you-type against the
projection — the header search already owns that job.

D50 was revised at the same time: the spiral became a superformula curve, and then five
parameter families of it. The avatar is the one place a component was allowed to change
twice in a week, because a face that reads as a smudge in a table is not a face.


## Rejected alternatives

**Next.js + Postgres + web UI first (the superseded plan).** The UI was the source of
truth and the API was phase 6. That inverts the goal: the clients Korrekt must satisfy are
`git` and `gh`, and neither needs a web page.

**Next.js as the app framework.** Rejected for Phase 0–1 in favour of Hono (D15), and the
UI then landed as server-rendered Hono JSX (D22). It is not rejected forever: a client-side
app could arrive later as a separate service consuming the same API, without disturbing the
single-writer constraint.

**GitLab as substrate.** Emulating GHES is the requirement; GitLab's API is a different
product with its own object model.

**walgit as substrate.** Genuinely attractive and closer to the no-database instinct than
Enroute: no database at all (WAL in an object store, manifest CAS as the only commit
point), OIDC with stateless HMAC access tokens, per-repo `policy.json`, LFS, a web UI, and
exactly-once webhooks — all MIT, from one binary.

Not adopted, for three reasons specific to this product:
- Its API is its own (`/{owner}/{repo}/api/*`), so it buys nothing toward the hardest
  requirement, GitHub API compatibility.
- It has no pull-request or issue model at all — policy and push rules, not review.
- **No releases are published**, and its own README lists protected-URI clients and
  large-repository performance as open release gates.

Its ideas are adopted wholesale: D4 (stateless HMAC tokens), D5-ish per-repository policy,
and D7's conviction that durable state can be a log.

**Reconsider walgit** if tier 2 is dropped: in a world with no GitHub API requirement,
walgit is the better starting point.

## Open questions

None. Each question that used to be listed here was decided and now lives as a numbered
decision: token revocation (D24), where JSONL lives and backup (D28), the GHES version
(D23), UI rendering (D22), search (D27), anonymous read (D31), notifications (D26, then
email in D37) and groups and teams (D32).

**Not an open question, but a non-goal:** executing `.github/workflows`, and evaluating
build code inside the forge. Korrekt stores the results, leases jobs to disposable workers
and owns a small pipeline format of its own (D38, D39, D41); it is not an Actions runner.
Forgejo ships Act; Korrekt does not.

Resolved: ~~app framework~~ — Hono on Bun (D15). ~~gRPC client~~ — hand-rolled on
`node:http2` (D16). ~~GraphQL in scope~~ — yes (D17). ~~Product target~~ — a Forgejo
replacement (D18). ~~UI as a client of the API~~ — yes (D19). ~~SSH transport~~ — excluded,
permanent (D20). ~~Git LFS~~ — excluded, permanent (D20). ~~Merge strategy~~ — squash only
(D21). ~~UI rendering~~ — server-rendered Hono JSX (D22). ~~Target GHES version~~ — pinned
by D23. ~~Token revocation~~ — `jti` list (D24). ~~Organisations and teams~~ — claims-only
(D25). ~~Notifications~~ — in-app only (D26). ~~Email notifications~~ — a queue drained by
the writer, with a development sink (D37). ~~Search~~ — projection scan, FTS5 with the
D7 trigger (D27). ~~Where JSONL lives~~ — the app data volume (D28). ~~Backup~~ — a CLI and
a rehearsed restore (D28, Phase 9). ~~Anonymous read~~ — public repositories are readable and
cloneable without a credential; private ones stay claims-only (D31). ~~Organisations and
teams~~ — stored groups and teams, one level, claims still decide access (D32). ~~Review
requirements~~ — a flat count plus team rules, additive and free (D33). ~~CLI sign-in~~ — the
OAuth device flow, as GHES serves it (D34). ~~CI~~ — the forge stores results and leases
jobs; Korrekt ships a Docker runner, and `.github/workflows` execution is a client concern
(D39, D41). ~~GitLab compatibility~~ — none, permanently (D40). ~~Webhook scope~~ —
repository and group, one delivery path (D42). ~~Runner credentials~~ — scoped to one
repository, read-only (D43). ~~Mirroring~~ — pull-only, policy checked before the fetch
(D44). ~~Wiki and packages~~ — none, permanently (D45). ~~Fork content~~ — a fork is filled
by a fetch from this deployment's own Git listener, refs only (D46). ~~Forking Enroute~~ —
upstream, pinned, never vendored; the engine is behind one interface and would be replaced,
not forked (D47).

## Verification log

Checked against primary sources on 2026-11-12 rather than assumed:

- Enroute ships `ghcr.io/enroute-sh/enroute` at an immutable version tag (D2);
  `--host 0.0.0.0` is required in a container; hooks reach a host app through
  `host.docker.internal` with `--add-host`.
- Enroute supports Git smart HTTP only; SSH and `git://` are roadmap. It does not
  terminate TLS or authenticate API callers. `UpdateRefs` does not run `pre_receive`.
  `post_receive` is best-effort. Read limits: 100 repos/commits per page, 50 000
  tree/diff entries.
- `cli/cli` source: PR and issue operations are GraphQL (`api/queries_pr.go`).
- `cli/cli` `internal/ghinstance/host.go`: GHES REST prefix `/api/v3/`, GraphQL
  `/api/graphql`, both hardcoded `https://`.
- `cli/go-gh` `pkg/auth/auth.go`: `IsEnterprise()` excludes `github.localhost`, which is
  what makes plain-HTTP local development possible; `GH_ENTERPRISE_TOKEN` is used for
  enterprise hosts.
- The installed `gh` — the reference client of `docs/0005-gh-cli-compatibility.md` —
  contains `github.localhost`, `api/v3`, `api/graphql`, `GH_ENTERPRISE_TOKEN`,
  `x-oauth-scopes`, and `vnd.github` strings. It does **not** contain
  `x-ratelimit-limit` or `x-github-api-version`, so those headers are emitted for other
  clients but are not `gh`-blocking.
- Bun (the version D14 records) is installed on the host, and `oven/bun:1` plus
  `oven/bun:1-alpine` both resolve from the local daemon. Bun documents Next.js support
  through `bun --bun next dev|build|start`, which is why that prefix is mandatory in D14.
