# Phase 0–1 checklist

Executable version of [0001-architecture.md](./0001-architecture.md). Each item has an
acceptance criterion, not just an action. Tick in order; do not start Phase 1 until Phase 0
is green.

## Environment as found (2026-11-12)

| Tool | Version | Note |
|---|---|---|
| docker | 29.9.3 | compose subcommand available |
| podman | absent | use `docker`, not `podman` |
| git | 2.55.0 | fine; Enroute thin-pack quirk only affects < 2.50 |
| gh | 2.45.0 | has `github.localhost` support — verified in the binary |
| bun | 1.4.4 | the toolchain (D14); `oven/bun:1` and `oven/bun:1-alpine` both resolve |

Bun is authoritative: package manager, runtime, test runner, bundler. The host's `node` and
`npm` are Bun shims and are not used directly. Exactly one lockfile exists — `bun.lock` —
and it is committed.

---

## Phase 0 — Containerized substrate

### 0.1 Decide the hostnames

Dev, forced by `gh`:

| Host | Serves |
|---|---|
| `github.localhost` | Git smart HTTP (Enroute) + `/api/*` hooks |
| `api.github.localhost` | REST at `/…`, GraphQL at `/graphql` |

Prod: one hostname, e.g. `git.korrekt.example`. `gh` will derive `/api/v3/` and
`/api/graphql` from it and require `https://`.

- [ ] **Accept:** `getent hosts api.github.localhost` returns a loopback address.
  If it does not, add `/etc/hosts` entries (operator action, one line each). systemd-resolved
  usually answers `*.localhost`; glibc alone does not.

### 0.2 Compose: Enroute, pinned and unpublished

The service is the one in `docker-compose.yml`; the snippet repeats its shape, not its tag,
because the tag is written in that file and nowhere else (D2).

```yaml
services:
  enroute:
    # image: the tag pinned in docker-compose.yml (D2) — the one place it is written
    command: >
      dev --dir /data --host 0.0.0.0 ${ENROUTE_HOOKS_FLAGS:-}
    volumes: ["enroute-data:/data"]
```

Hooks stay disabled until 0.5 is green. Enable them in Phase 1 with:

```sh
ENROUTE_HOOKS_FLAGS="--hooks http://app:3000/api/enroute/hooks --enable authorize" \
  docker compose up -d
```

A failing hook fails *every* Git request, so debugging hooks and Git together wastes a day.

- [ ] Image tag is the pin from `docker-compose.yml` (D2), not `latest`, not `curl | sh`.
- [ ] `--host 0.0.0.0` present.
- [ ] No `ports:` for 8080 or 50051 on the enroute service. Nothing outside compose reaches
      either port; the proxy is the only public entry.
- [ ] **Accept (after Phase 1):** `docker compose logs enroute` shows the startup banner with
      `hooks authorize -> http://app:3000/api/enroute/hooks`.

### 0.3 Reverse proxy with Host routing

Two hostnames must reach two different services, so a proxy is required even in dev.

**Port 80 is mandatory in dev.** `gh` rejects a `--hostname` containing a colon, so the
plain-HTTP dev endpoint must be reachable on port 80. There is no `localhost:8080`
workaround for `gh`.

```caddyfile
http://github.localhost {
	handle /api/* { reverse_proxy app:3000 }
	reverse_proxy enroute:8080
}
http://api.github.localhost {
	reverse_proxy app:3000
}
```

- [ ] Git paths are passed through unstripped, so the Enroute repo key equals the URL path.
- [ ] Publish port 80 on **both** `127.0.0.1` and `[::1]`. `*.localhost` resolves to `::1`
      first on this machine, so publishing only IPv4 makes every client silently rely on an
      IPv4 fallback.
- [ ] **Accept:** `curl -s -H 'Host: api.github.localhost' localhost/` reaches the app, and
      `curl -s -H 'Host: github.localhost' localhost/x.git/info/refs?service=git-upload-pack`
      reaches Enroute.

### 0.4 App skeleton in a container

- [ ] `oven/bun:1` base image (D14). Host toolchain is not used.
- [ ] `bun install --frozen-lockfile` in the build; `bun.lock` committed, `node_modules`
      ignored.
- [ ] Hono on `Bun.serve`, one long-lived process. No multi-worker, no serverless. See D7 and
      D15.
- [ ] `/api/enroute/hooks` reserved and excluded from any auth middleware.
- [ ] **Accept:** `docker compose up` and the app answers on both hostnames.

### 0.5 Prove Git works before writing any product code

- [ ] **Accept, with hooks still off:**
      `git clone http://github.localhost/acme/widgets.git` after a first push succeeds.
- [ ] **Accept:** `gh repo clone acme/widgets` clones via `http://github.localhost/…`.

> Do not enable hooks until 0.5 is green. A failing hook fails every Git request, and
> debugging two unknowns at once wastes a day.

---

## Phase 1 — Hooks, tokens, and REST tier 1

### 1.1 The hook endpoint

- [x] `POST /api/enroute/hooks`, `Content-Type: application/x-protobuf`.
- [x] Body read exactly once as raw bytes:
      `new Uint8Array(await request.arrayBuffer())`. Same bytes for digest check and decode.
      Never `request.json()`.
- [x] Signature verified **before** parsing, against the authority and path of
      `hooks.endpoint_url` — which is `app:3000` and `/api/enroute/hooks`, not the public
      hostname.
- [x] Public key read from the Enroute volume (`/data/hooks-signing-key.pub.pem`); path
      configurable. Loaded lazily, because Enroute writes it on first run and a boot-time
      read would race.
- [x] Fails closed: `401` for a bad signature, `500` when the key is not yet available.
      The two are deliberately different — "I cannot check" is not "you are lying".
- [x] Verifier reproduces **both** published Enroute test vectors, and the derived RFC 7638
      thumbprint matches Enroute's published `keyid` bit for bit.
- [x] Every one of the four hook bodies has a `bun test` unit test, built by hand at the
      wire level, including a `pre_receive` where `oldObjectId` is absent (branch create)
      and a delete, which arrives with `force: false`.
      *Still owed: one captured real `HookRequest` from a live Enroute as a fixture, to
      prove the hand-built encoder and Enroute's agree.*
- [ ] Responses: a refusal is a field inside a `200`, never a status code.

### 1.2 Token issuance

- [x] `HMAC(secret, {sub, login, groups, exp})`, signed with `Bun.CryptoHasher`. Stateless:
      nothing else is stored; a `jti` goes on the revocation list when a token must die
      (D4, D24).
- [x] Accepted as a Git HTTP Basic password **and** as a Bearer token.
- [x] Minted with `bun run token …` for now; the browser "create token" button arrives with
      the OIDC flow.
- [x] Expired, tampered and wrongly-signed tokens are refused (`tests/token.test.ts`).
- [x] **Accept:** the token authenticates `gh auth login --with-token`, and
      `gh auth status` succeeds. Verified against the live stack.

### 1.3 `authorize`

- [x] Token verified → claims. `actor` is the token's `sub`, never an email and never the
      token itself.
- [x] No credential → `DENIAL_UNAUTHORIZED` with `Www-Authenticate: Basic realm="korrekt"`
      plus help text. Both verified reaching the client through Enroute and Caddy:
      `HTTP/1.1 401`, `Www-Authenticate: Basic realm="korrekt"`, help as the body.
- [x] Read/write from group claims (`korrekt:<owner>:read|write`, where write implies read),
      not from a table (D5).
- [x] `ACCESS_UNSPECIFIED` refused rather than guessed at.
- [x] `DENIAL_NOT_FOUND` for a repository the registry does not know (D10). The registry
      cache reads `ListRepositories`; a cache that has never loaded fails the hook with a
      500 rather than answering not-found.
- [x] **Accept:** anonymous is challenged; a read token clones; a read token cannot push
      (403); a write token pushes; both URL spellings of a repo resolve to one key.

### 1.4 REST tier 1

Minimum set: `/user`, `/meta`, `/rate_limit`, `/repos/{o}/{r}`, `/repos/{o}/{r}/contents/{path}`,
`/repos/{o}/{r}/git/{refs,commits,trees,blobs}`.

- [x] `Accept: application/vnd.github+json` honoured.
- [x] `Link` header pagination; `ETag` + `304` on immutable resources.
- [x] `X-OAuth-Scopes` emitted — `gh auth status` reads it.
- [x] `X-RateLimit-*` and `X-GitHub-Api-Version` emitted for other clients.
- [x] **Accept:** `gh repo list <owner>`, `gh repo view acme/widgets`, `gh api /user` all
      succeed against `github.localhost`. The reference `gh` uses `/graphql` for these, so
      the GraphQL viewer/repository/repository-owner subset also had to land.

### 1.5 Phase 1 exit

Code is not "done" until all four hold:

- [x] `git push` and `git clone` work over HTTPS with a token.
- [x] `gh auth login --hostname github.localhost --with-token` then `gh repo list <owner>`
      works.
- [x] A push to a branch that policy forbids is refused with a human-readable `reason`.
- [ ] `post_receive` is treated as advisory only: a CI-visible state exists that reconciles
      from `ListRefs`, not solely from the hook.

---

## Stop line

After 1.5, continue into Phase 2 of [0002-roadmap.md](./0002-roadmap.md).

The question this line used to ask — *is tier 2 in scope?* — was answered on 2026-11-19:
it is (D17). The project is committed to being "a forge that `gh pr` accepts", not merely
a Git host that repository tooling tolerates.
