# Korrekt

A self-hosted Git forge that pretends to be a GitHub Enterprise Server, so that
`git`, `gh`, and your editor's GitHub integration work without knowing the
difference.

*Korrekt* is Swedish for *correct*. That is the whole ambition: nothing clever in
the interface, everything correct underneath.

- **Status:** early. Git over HTTPS works with tokens and permissions; almost
  nothing above the transport does yet.
- **Scope:** a personal hobby project. Built in spare time, on personal
  hardware, at personal expense.
- **Goal:** a self-hosted replacement for Forgejo, with a web UI that looks and
  behaves like GitHub.
- **There is no web UI yet.** Deliberately: the UI is a client of Korrekt's own
  API (D19), so the API comes first for every feature.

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
echo 'ENROUTE_HOOKS_FLAGS=--hooks http://app:3000/api/enroute/hooks --enable authorize' > .env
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
| `src/app.ts` | The whole HTTP surface. One Hono app. |
| `src/enroute/hooks/` | Signature verification and the hook contract |
| `proto/` | Enroute's `.proto` files, vendored from the pinned tag |
| `tests/` | `bun test` unit and route tests |
| `docs/0001-architecture.md` | Every decision, and why |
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

## License

Not chosen yet.
