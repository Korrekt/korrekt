# Developing Korrekt

## Running it

```sh
docker compose up -d
```

That is the whole command. It brings up the full development stack — Enroute,
rqlite, the app, Caddy, the runner, the development IdP and the mail sink — and
`http://github.localhost` is the app.

The container runs **this checkout**, not a copy baked into an image: `src`,
`docs` and `scripts` are mounted read-only and the app runs under
`bun --watch`, so saving a file restarts it. The tab you are looking at reloads
itself when it does (0066): the server publishes its build stamp to open pages,
and a page rendered from an older one refreshes once. There is nothing else to
run, and no window in which the browser shows older code than the working tree.

`docker compose up -d --build` is only needed when a dependency changes, because
the image still provides the Bun runtime and `node_modules`.

Every service publishes on loopback only: the proxy on ports 80 and 443, the
mail sink’s viewer on 8025, the IdP on 8899. Enroute publishes nothing at all
(D2), and its `8080` and `50051` stay inside the compose network.

To check what is actually live, compare two numbers:

```sh
curl -s http://github.localhost/healthz          # {"build":"…"}
find src docs -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-12
```

The same value means the page in front of you is the code in front of you. A
page whose `<meta name="korrekt-build">` differs from `/healthz` is a page the
browser is holding; a `/healthz` that differs from the shell means the container
started before the edit.

## Demo data

```sh
docker compose exec -T app bun scripts/seed-demo.ts
```

It creates `octocat/enroute-041` with thirty issues, four pulls, labels,
milestones and a week of backdated activity, and mints day-long tokens for
octocat, anner, bjorn and dana. Re-running it replaces that one repository. The
landing page screenshots are captured from it.

## Talking to the stack from `gh`

Both hostnames answer over HTTPS as well as HTTP. Caddy terminates TLS at the
edge with its own CA (`tls internal`), and forwards plain HTTP to the app, which
still speaks only HTTP upstream (D2). Plain HTTP keeps working rather than
redirecting, because `KORREKT_PUBLIC_URL` and every link the app renders are
`http://`.

`gh` does not need the certificate on this hostname: it treats `*.localhost` as
a development host and sends REST and GraphQL to `http://api.github.localhost/`.
Everything else that insists on TLS does need it — a browser, `curl`, a Go
client pointed at `https://github.localhost`, and a `git clone` from that URL —
and so will `gh` the day it stops special-casing the name.

### Trusting the CA

The root CA lives on the `caddy-data` volume, so it survives the proxy
container being recreated; only `docker compose down -v` rotates it. Export it:

```sh
docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt data/caddy-root.crt
```

`data/` is gitignored, so the copy stays out of the tree. Command-line clients
that use Go’s TLS stack (`gh`, most cloud CLIs) read:

```sh
export SSL_CERT_FILE=$PWD/data/caddy-root.crt
```

Git has its own variable:

```sh
export GIT_SSL_CAINFO=$PWD/data/caddy-root.crt
```

A browser imports the same file into the trust store it actually consults.
Chrome, Chromium and `curl` on Debian/Ubuntu read the system store:

```sh
sudo cp data/caddy-root.crt /usr/local/share/ca-certificates/korrekt-caddy.crt
sudo update-ca-certificates
```

Firefox keeps its own store and still warns unless
`security.enterprise_roots.enabled` is set; accepting the warning once for
`https://github.localhost` is the cheaper answer.

Verify without a browser:

```sh
curl --cacert data/caddy-root.crt https://github.localhost/healthz
curl --cacert data/caddy-root.crt https://api.github.localhost/healthz
```

### Getting a token

A personal access token is a row in the store (0067), so the script has to run
where the store is reachable: inside the app container.

```sh
docker compose exec -T app bun scripts/mint-token.ts \
  --name laptop --sub user-1 --login octocat --groups korrekt:octocat:admin
```

It prints the token once — the store keeps only its hash — and the row appears
under **Settings → Access tokens**, where it can be revoked. `--sub` is required
and is the identity; `--login` defaults to it; `--groups` decides what the token
may do — `korrekt:<org>:<role>`, for example `korrekt:acme:write`; `--name`
defaults to `cli`; `--days` defaults to 90.

`KORREKT_TOKEN_SECRET` is not involved. It signs runner tokens and CI job
capabilities (D43, 0046), which expire in minutes; rotating it does not sign a
person out.

Then log `gh` in, in a config directory of its own so real `github.com`
credentials are never read or written:

```sh
export GH_CONFIG_DIR=$PWD/.scratch/gh
gh auth login --hostname github.localhost --with-token < token
gh auth status     # must list github.localhost and no other host
export SSL_CERT_FILE=$PWD/data/caddy-root.crt
GH_HOST=github.localhost gh repo view octocat/enroute-041
```

Name the host on every command (`--hostname`, `GH_HOST`, or `-R` for a
repository) and `gh` cannot reach `github.com`. The demo repositories
(`octocat/enroute-041`, `octocat/widgets`) and their issues, pull requests and
check runs come with the `korrekt-data` volume; `gh repo list` shows them.

## The HA stack

`compose.ha.yaml` is an **override**, not a second stack: it keeps the pinned Enroute
image, the network and the base volumes, turns the single rqlite node into three voters
behind the same proxy, and replaces the app with three replicas (`app-1`, `app-2`,
`app-3`). It is how the multi-replica and store-failover promises in
`docs/admin/operations.md` are exercised, and it is safe to run beside the development
stack.

```sh
docker compose -f compose.yaml -f compose.ha.yaml up -d --build   # project korrekt-ha
docker compose -f compose.yaml -f compose.ha.yaml down -v
```

- The proxy publishes on loopback **18080/18443** because the development stack owns
  80/443. `curl -H 'Host: github.localhost' http://127.0.0.1:18080/healthz` shows which
  replica answered (`instance`). Enroute still publishes nothing (D2).
- The store is three rqlite voters. The replicas reach them at
  `http://rqlite.cluster:4001`, the proxy's `:4001` site; the store publishes nothing
  either, and a killed voter leaves the proxy's pool while the other two elect a leader.
- The project name is `korrekt-ha`, so containers are `korrekt-ha-app-1-1` and volumes
  are `korrekt-ha_*`. Neither `up` nor `down -v` here can touch development data.
- The single `app` service, the runner, the IdP and the mail sink are disabled by
  profile: this stack is about the app replicas. Use the development stack for SSO,
  mail and CI. (The runner is not merely disabled — its `KORREKT_URL` names the single
  `app` service, so it would not start against this stack without a change.)
- The source is mounted read-only as in development, so an ordinary edit is picked up by
  restarting a replica, not by rebuilding:

  ```sh
  docker compose -f compose.yaml -f compose.ha.yaml restart app-2
  ```

  Rebuild (`--build`) only when a dependency changes.

The drill does the bring-up and the teardown for you:

```sh
bun scripts/ha-drill.ts            # run everything, then remove containers and volumes
bun scripts/ha-drill.ts --keep     # leave the stack up; add --json for a summary line
bun scripts/ha-drill.ts --only webhook,schema   # re-run named steps on a live stack
bun scripts/ha-drill.ts --only failover         # just the two store-failover steps
KORREKT_HA=1 bun test tests/ha-live.test.ts     # the same drill through the test runner
```

`--only failover` kills the store's leader, waits for an election (0.9–2.2s on this
host), writes an issue through the new leader and reads it back, then proves a write
issued during the election is refused with a visible failure rather than reported as
done and dropped.

It kills replicas and store voters on purpose. Every wait in it is bounded, and each
failure names the step and what was observed. Leave `KORREKT_HA` unset for the normal
suite; the live test is skipped and nothing needs Docker.

## Toolchain

Bun only. No npm, pnpm, yarn or Node.

```sh
git config core.hooksPath .githooks   # refuses a commit that credits a tool
bun install
bun test          # must pass before every commit
bun check         # tsc --noEmit plus checks; must be clean
bun fmt           # the one formatter; must leave no diff
bun run dev       # the app alone, without the containers around it
```

`bun fmt` is the formatter, and it is not optional: the tree is formatted by it, so it
must leave no diff before a change is finished. `bunfig.toml` pins the only setting that
differs from the tool's defaults — `printWidth = 100`, the width the code was written at.
Change the config, not the output; a hand-wrapped line is a line the next `bun fmt` will
rewrite. Generated files (`src/web/file-icons/`, `docs/contributor/design/file-icons.js`)
are formatted by the script that writes them, through the same `bun fmt`.

`bun.lock` is the single lockfile and is committed. Dependencies are deliberately
minimal: Hono and `graphql` are the runtime dependencies. Before adding one, check
whether Bun already ships it — `Bun.CryptoHasher`, `crypto.subtle`, `Bun.file`,
`Bun.serve`, `bun:sqlite`, `Uint8Array.fromBase64`.

## Where things live

| Path                          | Contains                                                  |
| ----------------------------- | --------------------------------------------------------- |
| `src/app.ts`                  | `createApp(...)` and the route table                      |
| `src/enroute/hooks/`          | hook route, signature verification, protobuf wire decoder |
| `src/enroute/grpc/`           | hand-rolled HTTP/2 gRPC client                            |
| `src/enroute/api/`            | typed Enroute calls, repository registry                  |
| `src/store/`                  | the store and its schema                                  |
| `src/policy/`                 | access, approvals, checks, merge, merge queue             |
| `src/api/v3/`                 | REST tier                                                 |
| `src/api/graphql/`            | GraphQL subset                                            |
| `src/auth/`                   | tokens, sessions, passkeys, OIDC                          |
| `src/ci/`, `src/runner/`      | pipelines, scheduler, runner                              |
| `src/web/`                    | server-rendered pages, console view, avatars              |
| `docs/`                       | documentation, rendered at `/docs`                        |
| `docs/contributor/design/`    | the visual contract and its reference implementation      |
| `docs/contributor/decisions/` | one file per decision                                     |

## Testing rules

- The hook path is security-critical. Tests are not optional there. The verifier is
  validated against Enroute's **published vector**, not our own output, and the
  failure cases the Enroute docs prescribe are covered: a changed body, a `created`
  of `0`, a signature against a different configured authority.
- Inject the clock (`now`) rather than reading the wall clock, or skew checks cannot
  be tested.
- Route tests go through `createApp({ ... })` with injected options, never the
  module-level app, so no filesystem or environment is involved.
- API and UI tests use a fake `EnrouteClient` and a temporary store. Tests that need
  a real container are opt-in with `KORREKT_INTEGRATION=1`.
- The GraphQL subset grows by capturing what `gh` sends with `GH_DEBUG=api`; the
  captured shape goes into `tests/api/`.
- `Bun.markdown` passes raw HTML through, so the renderer is told there is none
  (`noHtmlBlocks`, `noHtmlSpans`) and link schemes are allowlisted. Never pre-escape
  the source: code would be escaped a second time.

## Conventions

- Conventional commits: `feat`, `fix`, `docs`, `chore`, `test`. The body explains
  the reasoning and the trade-off, not the diff.
- Comments explain **why**, especially where a decision is counter-intuitive or
  security-relevant. Cite the decision by number (`0007`) where it applies.
- Failures are legible: 500 for "we cannot check", 401 for "you are not who you say
  you are", 403 for "known and not allowed".

## Changing a decision

Decisions are not edited into something else. Add a new record in
`docs/contributor/decisions/`, mark the old one superseded with a link, and say why. The
template:

```md
# NNNN — Title

- **Status:** Proposed | Accepted | Superseded by NNNN | Rejected
- **Date:** YYYY-MM-DD

## Context

## Decision

## Consequences
```

## Commits and review

Commit continuously. Do not leave work uncommitted across tasks. Push to `origin`
(`Korrekt/korrekt`) when a task is complete, and never force-push `main`.

Nothing secret is committed. `.env` is local; `.env.example` carries the keys with
empty values.
