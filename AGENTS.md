# AGENTS.md

Working notes for anyone — human or agent — changing this repository. Read this
before you touch anything, then read `docs/contributor/architecture.md` and the
decision records in `docs/contributor/decisions/`. Those decisions are binding,
not suggestions.

## What this project is

A self-hosted Git forge that presents itself to clients as GitHub Enterprise
Server, so `git`, `gh` and editor integrations work unchanged, with a web
interface of our own.

[Enroute](https://enroute.sh) serves Git smart HTTP, stores objects and holds
refs. Korrekt (this repo) owns identity, policy and review state, and answers
Enroute's signed hooks. **Do not implement any part of the Git wire protocol.**
If a task looks like pack negotiation, it is already solved by Enroute.

## Where the truth lives

| Path                               | Contains                                                      |
| ---------------------------------- | ------------------------------------------------------------- |
| `docs/contributor/architecture.md` | The system shape, request path, trust boundaries              |
| `docs/contributor/decisions/`      | One file per decision, numbered, with rejected alternatives   |
| `docs/contributor/roadmap.md`      | **What is owed**, parity matrix, phases, divergences          |
| `docs/contributor/design/`         | The visual contract and its reference implementation          |
| `docs/user/`, `docs/admin/`        | Published documentation, served at `/docs`                    |
| `deploy/`                          | The one-container release: image, entrypoint, generated files |

A decision is cited by number (`0007`). Changing one means a new record that
supersedes the old, not an edit and not a code comment that disagrees.

When the next task is not already named, start at **What is owed** in the roadmap: it
is the ordered queue, each item naming the code path and the decision it needs. Take
the top item unless the person asking says otherwise. An item leaves that list in the
commit that closes it.

## Non-negotiable constraints

Each of these has a silent failure mode. They are not stylistic.

| #   | Rule                                                                                              | Why                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | Never install Enroute on the host. Containers only, tag pinned in `compose.yaml`, never `latest`. | `latest` moves; a minor version can change the storage format                                           |
| 2   | Never publish Enroute's ports `8080` or `50051`.                                                  | It terminates no TLS and authenticates no API caller                                                    |
| 3   | Read the hook body **once** as bytes: `new Uint8Array(await c.req.arrayBuffer())`                 | The signature covers the exact bytes that arrived; re-encoding breaks every call                        |
| 4   | Never `c.req.json()` on the hook route                                                            | Same reason, and it fails as a 400 with no clue                                                         |
| 5   | Verify signatures against `ENROUTE_HOOKS_URL`, never the arriving `Host`/path                     | A proxy rewrites those; Enroute signed the configured string                                            |
| 6   | Verify the `Content-Digest` against the bytes yourself                                            | The signature covers the _header_, never the body                                                       |
| 7   | Refuse any covered-component list except `("@method" "@authority" "@path" "content-digest")`      | Otherwise a caller drops `content-digest` and signs nothing about the body                              |
| 8   | Take the algorithm from the key, never from `alg` in the message                                  | A caller who picks `alg` picks something it can forge                                                   |
| 9   | Every hook failure fails closed                                                                   | A failing hook fails the Git request. That is correct                                                   |
| 10  | Merges are commits Korrekt pushes, never `UpdateRefs`                                             | `UpdateRefs` does not run `pre_receive`, so it bypasses all policy                                      |
| 11  | A push may not create a repository                                                                | Answer `DENIAL_NOT_FOUND` for unknown keys, or anyone can mint repos                                    |
| 12  | No replica may hold unique state                                                                  | Any node serves any request; the store orders writes, and work is claimed by lease                      |
| 13  | An audit record is written in the same transaction as the mutation                                | A successful mutation with no record does not exist                                                     |
| 14  | Push only to `origin` — `Korrekt/korrekt` — and work on `main` only; never force-push it          | Another remote publishes unreviewed work; another branch splits work the owner cannot see               |
| 15  | Never credit an AI tool or agent anywhere — commit message or trailer, code comment, doc, PR text | A tool is not an author. A commit credit survives a force-push; only deleting the repository removes it |

## Toolchain

**Bun only.** No `npm`, `pnpm`, `yarn`, or Node. `bun.lock` is the one lockfile
and is committed.

```sh
docker compose up -d  # the development stack; its one command
bun install
bun test              # must pass before every commit
bun check             # must be clean before every commit (`tsc --noEmit`, built in)
bun lint              # the line budget; must pass before every commit
bun fmt               # the formatter; must leave no diff (`bun fmt --check`)
```

No tracked text file may exceed **300 lines**. `bun lint` enforces it, and
`tests/lint.test.ts` fails `bun test` on the same rule. `lint-budget.json` lists the
files that were already over the cap when the rule landed, with the count each had:
a row is a ceiling, never a licence to grow, and `bun lint --fix` removes a row once
the file is under the cap — the ledger only shrinks. Split by responsibility, not by
line number: a module still has one reason to change.

Not measured, because their length is their format: ordered store migrations
(`src/store/schema/*.sql`), the copied Enroute contract (`proto/`), and the design
reference's plain CSS/JS/HTML mocks (`docs/contributor/design/**`), which must open from
disk and therefore cannot be split without the build step [0059](./docs/contributor/decisions/0059-visual-system.md)
deliberately does not have. Generated `bun.lock` and binary files are not measured either.

`docker compose up -d` brings up every service — Enroute, rqlite, the app, Caddy,
the runner, the development IdP and the mail sink — and the app container runs
**this checkout**: `src`, `docs` and `scripts` are mounted and it runs under
`bun --watch`, so a saved file is live on `http://github.localhost` in about a
second. The development loop is that one command; never add a stack or a profile
flag to get it. `compose.ha.yaml` is the one exception, and it is an **override**
for the multi-replica drill only: its project name, ports and containers are its
own. `--build` is for dependency changes only.

This file describes the development stack. The release is the one container in `deploy/`
([0116](./docs/contributor/decisions/0116-one-image-is-the-deployment.md)): it carries
Enroute, the store and the proxy at the tags `compose.yaml` pins, and `tests/deploy.test.ts`
fails when the two disagree. Do not add a second packaging shape or move one component's
tag on its own; an operator upgrades by moving the image tag, and nothing else.

A release is a tag of the form `v0.0.YYMMDDHHMMSS` in UTC, one per image:

```sh
git tag "v0.0.$(date -u +%y%m%d%H%M%S)" && git push origin --tags
```

Pushing it runs `.github/workflows/image.yaml`, which tests, then publishes
`ghcr.io/korrekt/korrekt` and `ghcr.io/korrekt/korrekt-runner` under that same version.
There is no `latest`; the tag is the version, and it sorts in time order.

`curl -s http://github.localhost/healthz` reports the fingerprint of the running
code (`build`), and every page carries the same value in
`<meta name="korrekt-build">`. Compare it with
`find src docs -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-12`
before concluding that a change did not take effect.

Dependencies are deliberately minimal — Hono and `graphql` are the runtime
dependencies. Before adding one, check whether Bun already ships the API:
`Bun.CryptoHasher`, `crypto.subtle`, `Bun.file`, `Bun.serve`,
`Uint8Array.fromBase64`, `bun:sqlite`, `bun check`, `bun fmt`.

Formatting is `bun fmt` and nothing else. `bunfig.toml` sets `printWidth = 100`, the
only deviation from the tool's defaults; do not hand-wrap against it, and do not add a
second formatter.

Protobuf is decoded by hand in `src/enroute/hooks/wire.ts` — no protobuf package,
no codegen. When the contract changes, update the field numbers in
`src/enroute/hooks/codec/`; `proto/` stays the reference, and the pinned Enroute
tag moves with it.

## Reference material

`.reference/enroute/` is a shallow clone of `enroute-sh/enroute` at the tag pinned
in `compose.yaml`. **Read it instead of fetching from the web.**

| Path                                                        | Contains                                            |
| ----------------------------------------------------------- | --------------------------------------------------- |
| `.reference/enroute/docs/reference/hooks.md`                | Every hook field                                    |
| `.reference/enroute/docs/reference/verify-the-signature.md` | Signing spec and test vector                        |
| `.reference/enroute/docs/reference/limitations.md`          | What the substrate cannot do                        |
| `.reference/enroute/docs/reference/fetch-from-a-remote.md`  | `FetchFromRemote`, used by mirrors and the importer |
| `.reference/enroute/proto/`                                 | The contract; `proto/` here is a copy               |
| `.reference/enroute/docs/build/0*.md`                       | The seven-chapter TypeScript tutorial               |

It is gitignored. Recreate with:

```sh
# The branch is the tag `compose.yaml` pins; bump both together.
git clone --depth 1 --branch v0.4.2 \
  https://github.com/enroute-sh/enroute.git .reference/enroute
```

## Testing

The hook path is security-critical. Tests are not optional there.

- Validate the verifier against the **published Enroute test vector**, not
  against your own output. `tests/signature.test.ts` does this; keep it working.
- Also test the failure cases the Enroute docs prescribe: a changed body, a
  `created` of `0`, and a signature against a different configured authority.
- Inject the clock (`now`) rather than reading the wall clock, or the skew checks
  cannot be tested.
- Route tests go through `createApp({ ... })` with injected options rather than
  the module-level `app`, so no file system or environment is involved.
- API and UI tests use a fake `EnrouteClient` and a temporary store; the only
  tests that need a real container are opt-in (`KORREKT_INTEGRATION=1`).
- The GraphQL subset is grown by capturing what `gh` sends with `GH_DEBUG=api`,
  not by guessing. Add the captured shape to `tests/api/`.
- `Bun.markdown` passes raw HTML through, so `renderMarkdown` turns that off
  (`noHtmlBlocks`, `noHtmlSpans`) and allowlists link schemes (`src/lib/markdown.ts`).
  Never pre-escape the source: the renderer escapes code again and `<` shows as
  `&lt;`. Documentation is user content for this purpose.
- Container tests are opt-in twice over: `KORREKT_INTEGRATION=1` for the real
  rqlite, `KORREKT_HA=1` for the replica drill. `bun scripts/ha-drill.ts` is the
  full three-replica run; it uses its own compose project and never touches the
  development stack. `bun scripts/bench.ts` is the volume measurement — its numbers
  belong in `docs/contributor/performance.md`, not in a commit message.

## Design

The visual contract is `docs/contributor/design/`. A component lands there with a
mock before the product uses it, and a product markup change updates its mock in the
same commit; when the mock asks for state the substrate cannot answer, the mock
moves and says why. [`docs/contributor/design/QA.md`](docs/contributor/design/QA.md)
is the index of one-sitting cards for the part only eyes can verify.

## Style

- Comments explain **why**, especially where a decision is counter-intuitive or
  security-relevant. Do not narrate what the code does.
- Name the governing decision (`0007`, `0012`) when code implements one.
- Failures should be legible: 500 for "I cannot check", 401 for "you are not who
  you say you are", 403 for "known and not allowed".
- Run `bun test`, `bun check` and `bun fmt` before committing; the formatter must leave
  no diff, which is why its settings live in `bunfig.toml` rather than in habit.

## Commits

- One branch: `main`. Commit and push there; no feature branches until the owner asks for one.
- Commit continuously; do not leave work uncommitted across tasks.
- Conventional-commit prefixes (`feat`, `fix`, `docs`, `chore`, `test`).
- The body explains the reasoning and the trade-off, not the diff.
- Push to `origin` when a task is complete. Never force-push `main`.
- Rule 15: never credit a tool in a commit. No co-author, sign-off or
  generated-with line naming an AI tool: tools are not authors, GitHub keeps an
  old commit reachable by SHA after a rewrite, and a credit can then only be
  removed by deleting the repository. `.githooks/commit-msg` refuses such a
  message, and `bun lint` refuses the same credit in a tracked file.
- Nothing secret is ever committed. `.env` is local; `.env.example` carries the
  keys with empty values.
