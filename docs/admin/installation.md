# Installation

Korrekt runs as a container next to Enroute, a proxy, and optionally an identity
provider, a mail sink and runners. Nothing runs on the host.

> **This page describes the shape a deployment will take, not one that ships
> yet.** The `compose.yaml` in the repository is the **development** stack: one
> rqlite node, plain HTTP on `github.localhost`, a development IdP and a mail
> sink. It comes up with one command — `docker compose up -d` — and the app runs
> the checkout rather than an image. Production packaging (TLS, three store
> nodes, an object store, no development services) is not defined yet, and the
> steps below are the intent to build against. See
> [Developing Korrekt](../contributor/development.md) for the stack that exists.

## Requirements

- Docker or Podman with Compose v2
- An S3-compatible bucket for uploads (avatars, release assets, run artifacts), and
  credentials that may create it or reach one an operator created
  ([0024](../contributor/decisions/0024-file-storage.md)). Without one, uploads fall back
  to a durable volume for the app's data directory, and every replica that serves a
  download needs that volume
- A hostname and a TLS certificate for the proxy
- Roughly 1 GB of RAM for the app, plus whatever runners need

## The stack

| Service   | Purpose                              | Notes                         |
| --------- | ------------------------------------ | ----------------------------- |
| `app`     | Korrekt: REST, GraphQL, pages, hooks | one process, replicas allowed |
| `enroute` | Git smart HTTP, objects, refs        | ports never published         |
| `rqlite`  | Korrekt's store                      | 3 nodes for availability      |
| `proxy`   | TLS termination, routing             | the only published port       |
| `idp`     | optional OIDC provider               | not needed to run             |
| `mail`    | optional development sink            | loopback only                 |

Enroute's API port `50051` and its Git port `8080` stay on the compose network.
It terminates no TLS and authenticates no caller; publishing either one exposes a
Git server that will answer anyone.

## Steps

1. Copy `.env.example` to `.env` and fill it in. The variables are described in
   [Configuration](./configuration.md).
2. Bring the stack up. In the development stack this is one command:

   ```sh
   docker compose up -d
   ```

   A deployment with a separate store would start rqlite first, then Enroute,
   then the app and the proxy, so that a boot that cannot reach the store fails
   visibly instead of retrying in a loop.

3. Confirm the app is up: `curl -fsS https://HOST/api/v3/meta` should answer with
   the advertised enterprise version.
4. Sign in. An account is created by an administrator — **Admin → Identity**, or
   `POST /api/v3/admin/identity/accounts` — or by an identity-provider sign-in when that
   provider has auto-provisioning on ([0079](../contributor/decisions/0079-an-account-is-created-by-an-administrator.md)).
   Administration is membership of the `korrekt:admin` group in the provider's groups
   claim, so with no provider and no account yet, a token minted inside the container can
   act as the first administrator deliberately:

   ```sh
   docker compose exec -T app bun scripts/mint-token.ts \
     --name bootstrap --sub <your-subject> --login <you> --groups korrekt:admin
   ```

5. Create your first repository. A push cannot create one; the repository is
   created explicitly, then you push to it.

## Importing an existing instance

If you are replacing a Forgejo, Gitea or GitHub repository, Korrekt can copy its Git
history, issues, pulls, comments, labels, milestones and reviews. It is a one-way,
administrator-run CLI, and the first run should be a dry run: it lists every author
that has no entry in your map and writes nothing.

```sh
docker compose exec -T app bun scripts/import.ts \
  --from https://git.example.com --token "$SOURCE_TOKEN" \
  --repository acme/widgets --dry-run
```

See [Importing from Forgejo or GitHub](./import.md) for the full procedure, what is
not carried, and how a second run resumes rather than duplicating.

## Local development

`github.localhost` is the only host `gh` will talk to over plain HTTP, which is why
the development stack uses it. Resolve it to `127.0.0.1` and use
`http://github.localhost` for `gh` and Git. [Developing
Korrekt](../contributor/development.md) covers that stack, including how to tell
whether the page you are looking at is the code you just wrote.

## Upgrades

Change the pinned tags in `compose.yaml`, then restart. Migrations run on boot
under a store-side lock, and a replica refuses to serve if its binary's schema
version does not match what the store holds — so a half-rolled-out deployment
stops rather than corrupting data.

That describes Korrekt's own tag. Enroute's is not always the same move: any Enroute
`0.x` release may change its storage format, and a release that did cannot read the
bucket it finds — the way to it is a migration that copies every repository over Git
into a new deployment, not a restart. Read Enroute's release notes before its tag
moves. See [Operations](./operations.md#upgrades).
