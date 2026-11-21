# Installation

Korrekt runs as a container next to Enroute, a proxy, and optionally an identity
provider, a mail sink and runners. Nothing runs on the host.

## Requirements

- Docker or Podman with Compose v2
- An S3-compatible object store (MinIO is in the development stack)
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
2. Start the store first, then Enroute, then the app:

   ```sh
   docker compose up -d rqlite
   docker compose up -d enroute
   docker compose up -d app proxy
   ```

3. Confirm the app is up: `curl -fsS https://HOST/api/v3/meta` should answer with
   the advertised enterprise version.
4. Sign in. With an identity provider configured, the first account to sign in
   becomes the instance administrator. Without one, use the bootstrap code printed
   once at startup in the app's logs.
5. Create your first repository. A push cannot create one; the repository is
   created explicitly, then you push to it.

## Local development

`github.localhost` is the only host `gh` will talk to over plain HTTP, which is why
the development stack uses it. Resolve it to `127.0.0.1` and use
`http://github.localhost` for `gh` and Git.

## Upgrades

Change the pinned tags in `compose.yaml`, then restart. Migrations run on boot
under a store-side lock, and a replica refuses to serve if its binary's schema
version does not match what the store holds — so a half-rolled-out deployment
stops rather than corrupting data. See [Operations](./operations.md).
