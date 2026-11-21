# AGENTS.md

Working notes for coding agents in this repository. Read this before changing
anything, then read `docs/0001-architecture.md` — its decisions are binding, not
suggestions.

## What this project is

A self-hosted replacement for Forgejo. It presents itself to clients as a GitHub
Enterprise Server so that `git`, `gh` and editor integrations work unchanged, and
it offers a web UI that looks and behaves like GitHub.

Read `docs/0001-architecture.md` for the binding decisions and `docs/0002-roadmap.md`
for the parity matrix and phase order before planning any work. Where this file and
those two disagree, those two win.

[Enroute](https://enroute.sh) serves Git smart HTTP, stores objects, and holds
refs. Korrekt (this repo) owns identity, policy, and review state, and answers
Enroute's signed hooks. **Do not implement any part of the Git wire protocol.**
If a task looks like pack negotiation, it is already solved by Enroute.

## Non-negotiable constraints

Each of these has a silent failure mode. They are not stylistic.

| # | Rule | Why |
|---|---|---|
| 1 | Never install Enroute on the host. Containers only, tag pinned in `compose.yaml`, never `latest`. | `latest` moves and is rebuilt; `0.x` can change the storage format |
| 2 | Never publish Enroute's ports `8080` or `50051`. | It does not terminate TLS and does not authenticate API callers |
| 3 | Read the hook body **once** as bytes: `new Uint8Array(await c.req.arrayBuffer())` | The signature covers the exact bytes that arrived; re-encoding breaks every call |
| 4 | Never `c.req.json()` on the hook route | Same reason, and it fails as a 400 with no clue |
| 5 | Verify signatures against `ENROUTE_HOOKS_URL`, never the arriving `Host`/path | A proxy rewrites those; Enroute signed the configured string |
| 6 | Verify the `Content-Digest` against the bytes yourself | The signature covers the *header*, never the body |
| 7 | Refuse any covered-component list except `("@method" "@authority" "@path" "content-digest")` | Otherwise a caller drops `content-digest` and signs nothing about the body |
| 8 | Take the algorithm from the key, never from `alg` in the message | A caller who picks `alg` picks something it can forge |
| 9 | Every hook failure fails closed | A failing hook fails the Git request. That is correct |
| 10 | Merges are commits Korrekt pushes, never `UpdateRefs` | `UpdateRefs` does not run `pre_receive`, so it bypasses all policy |
| 11 | A push may not create a repository | Answer `DENIAL_NOT_FOUND` for unknown keys, or anyone can mint repos |
| 12 | Exactly one writer process | The JSONL projection is not safe with two. No multi-worker, no serverless |
| 13 | No SQL database unless the documented trigger fires | See D7: a second process, or >100k records in one table |
| 14 | Push only to `origin` — `Korrekt/korrekt`, which is **private** — and never force-push `main` | Anything else publishes work that has not been reviewed, or rewrites history others may have |

## Toolchain

**Bun only.** No `npm`, `pnpm`, `yarn`, or Node. `bun.lock` is the one lockfile
and is committed.

```sh
bun install
bun test              # must pass before every commit
bun check             # must be clean before every commit (`tsc --noEmit`, built in)
bun run dev           # app outside compose
```

Dependencies are deliberately minimal — Hono and `graphql` (explicitly named by
D8) are the runtime dependencies, and the goal is to keep it that way. Before adding one, check whether Bun
already ships the API: `Bun.CryptoHasher` (hashing), `crypto.subtle` (Ed25519),
`bun:sqlite`, `Bun.file`, `Bun.serve`, `Uint8Array.fromBase64`, `bun check`, `bun fmt`.

Protobuf is decoded by hand in `src/enroute/hooks/wire.ts` — no protobuf package, no
codegen (D14/D15). When the contract changes, update the field numbers in
`src/enroute/hooks/codec.ts`; `proto/` stays the reference.

## Reference material

`.reference/enroute/` is a shallow clone of `enroute-sh/enroute` at the tag pinned in
`compose.yaml`. **Read it instead of fetching from the web.**

| Path | Contains |
|---|---|
| `docs/0001-architecture.md` | Every decision, D1–D45, with consequences |
| `docs/0002-roadmap.md` | Forgejo parity matrix, phases, risks, divergences |
| `docs/phase-0-1-checklist.md` | Phase 0–1, step by step, with acceptance criteria |
| `docs/0003-operations.md` | Backup, restore, upgrades, logs, webhooks and the merge queue |
| `docs/design/` | The visual contract: spec, tokens, components, and the mocks the app must match |
| `src/enroute/grpc/` | Hand-rolled HTTP/2 gRPC client (D16) |
| `src/enroute/api/` | Typed Enroute calls and the repository registry |
| `src/store/` | Append-only JSONL review state and its projection (D7) |
| `src/api/v3/` | REST tier 1 |
| `src/api/graphql/` | The GraphQL subset `gh` asks for |
| `src/auth/` | Tokens, JWE sessions and credentials |
| `src/web/` | Server-rendered Hono JSX pages (D22) |
| `src/api/v3/protection.ts` | Branch protection REST and the settings source |
| `src/api/v3/notifications.ts` | In-app notification threads |
| `src/api/v3/search.ts` | Projection search with GitHub qualifiers |
| `src/api/v3/releases.ts` | Releases and assets on the data volume |
| `src/api/v3/admin.ts` | Admin status and token revocations |
| `scripts/backup.ts`, `scripts/restore.ts` | Checksummed backup and restore |
| `.reference/enroute/docs/reference/hooks.md` | Every hook field |
| `.reference/enroute/docs/reference/verify-the-signature.md` | Signing spec and test vector |
| `.reference/enroute/skills/build-on-enroute/references/signature.md` | The signing base, step by step |
| `.reference/enroute/docs/build/0*.md` | The seven-chapter TypeScript tutorial |
| `.reference/enroute/docs/patterns/*.md` | Protected branches, merge requests, CI |
| `.reference/enroute/proto/` | The contract; `proto/` here is a copy |

It is gitignored. Recreate with:

```sh
# The branch is the tag `compose.yaml` pins; bump both together.
git clone --depth 1 --branch v0.4.1 \
  https://github.com/enroute-sh/enroute.git .reference/enroute
```

Protos in `proto/` are vendored from that tag. If you update them, update the
pinned image tag at the same time or they will disagree.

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
  not by guessing. Add the captured shape to `tests/api.test.ts`.
- `Bun.markdown` passes raw HTML through. User content must be escaped first and
  the generated links allowlisted (`src/lib/markdown.ts`).

## Style

- Comments explain **why**, especially where a decision is counter-intuitive or
  security-relevant. Do not narrate what the code does.
- Name the governing decision (`D7`, `D12`) when code implements one.
- Failures should be legible: distinct status codes for "I cannot check" (500)
  and "you are not who you say" (401).
- Run `bun test` and `bun check` before committing.

## Commits

- Commit continuously; do not leave work uncommitted across tasks.
- Conventional-commit prefixes (`feat`, `fix`, `docs`, `chore`, `test`).
- The body should explain the reasoning and the trade-off, not restate the diff.
- Push to `origin` when a task is complete. Never force-push `main`.
- Nothing secret is ever committed. `.env` is local; `.env.example` carries the keys
  with empty values.
