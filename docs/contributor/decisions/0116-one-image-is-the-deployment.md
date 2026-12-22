# 0116 — One image is the deployment

- **Status:** Accepted; the root-user point is superseded by [0117](./0117-non-root-images.md)
- **Date:** 2026-11-30

## Context

The only way to run Korrekt has been `compose.yaml`: five services, three of them
substrate, each with its own tag, plus a proxy and two development-only services. That is
the right shape for the people who build this and for a deployment that wants three store
voters. It is the wrong shape for a person who wants a forge for their team this afternoon.

It is also two upgrade questions where there should be one. Korrekt's schema version is
the app's, the storage format is Enroute's, and a volume carries both. A release note
that says "restart" is not something an operator should have to read before pressing
start, and the failure mode — a substrate that cannot read what the last one wrote — is
silent until a push fails.

Enroute is an implementation detail of this product. Its Git listener, its gRPC API and
its configuration are not a surface an administrator should learn, and its version is
not a knob an administrator should turn.

## Decision

Korrekt ships as one container.

- **One image, one container, one volume, one published proxy.** Enroute, the store,
  the proxy and the app run inside it, started in dependency order by
  [`deploy/start.ts`](../../../deploy/start.ts) and stopped together on `SIGTERM`.
- **The image tag is the only upgrade unit.** The substrate's versions are constants in
  [`deploy/Dockerfile`](../../../deploy/Dockerfile), equal to the pins `compose.yaml`
  names; `tests/deploy.test.ts` fails on a mismatch. No environment variable selects,
  moves or skips any of them, and no substrate is reachable without the image.
- **A release that moves a storage format carries the migration.** If a future Enroute
  cannot read what the previous image wrote, the image that moves it migrates `/data` as
  part of its start, or it is not released as an upgrade. The operator is never asked to
  choose between two tags.
- **Only the proxy is published.** Caddy listens on the port `KORREKT_PUBLIC_URL` names.
  Enroute's Git listener, its API and the store bind loopback, and the app does too
  (`KORREKT_BIND`), so a published port that nobody meant to publish still answers
  nothing (rule 2).
- **The substrate is not an operator surface.** The supervisor writes Enroute's
  configuration and the Caddyfile at every boot into `/data`, and overwrites every
  `ENROUTE_*` variable it passes on. A stale environment cannot make the app verify a
  different hook URL from the one Enroute signs (rule 5).
- **The operator sets the address, and nothing else is required.** `KORREKT_PUBLIC_URL`
  is the one mandatory variable; `KORREKT_TLS_EMAIL`, `KORREKT_DATA_DIR` and the app's
  existing identity, mail, bucket and retention variables are optional. `https://` means
  Caddy terminates TLS with ACME; `http://` is served as typed, for a deployment behind
  its own terminator.
- **One volume holds everything.** `/data` carries the store, the objects, the uploads,
  the certificates and the generated secrets. Secrets are created on first boot and
  reused, so a restart never signs anyone out or invalidates a hook.
- **The first boot mints one administrator token**, written to
  `/data/secrets/admin-token` (mode `0600`, 30 days) and never printed to the log. Without
  one, a fresh instance has no way in: accounts are created by an administrator or an
  identity provider, and there is no self-registration ([0079](./0079-an-account-is-created-by-an-administrator.md)).
- **One node, stated plainly.** The store is one rqlite voter and objects are a local
  `file://` bucket, so the container survives a restart and not the loss of its disk. High
  availability needs several nodes and a shared bucket, which is what `compose.ha.yaml`
  is for; this image does not scale out and does not claim to.

## Consequences

- An operator runs one command with one URL and gets a forge, a web interface, a working
  `git` remote and a working `gh` host.
- An upgrade is `docker pull` and a restart of the container on the same volume. The app
  migrates on boot, and refuses to serve a store a newer release wrote.
- The single image carries neither `git` nor the Docker CLI: the app never shells out to
  either (D1), and the worker that does stays a separate image.
- CI needs a second container. The runner mounts the Docker socket and is not part of the
  forge image, the same way `gitlab-runner` is not part of `gitlab-ce`.
- The container's network is a trust boundary: inside it, the store and the substrate's
  API authenticate nothing, which is why nothing inside it is published.
- The image runs as root, as appliance containers do, because the proxy binds 80 and 443
  and the volume is owned by whoever created it. The boundary is the container.
- `compose.yaml` remains the development stack and the multi-node option; it is not the
  install path.

## Rejected alternatives

- **A compose bundle with one command.** It still names four services and four tags, still
  asks the operator to learn Enroute, and still lets one tag move alone. The command is one
  line; the model is not.
- **Embedding Enroute in the app process.** It would put a storage engine, a supervisor and
  a Git server inside a request handler, and the upgrade question would not move: the
  format is still on the volume, and the code would still be replaced all at once — just
  with a worse failure mode.
- **A static rebuild of every component.** rqlite is musl-linked and Enroute is glibc;
  one `musl` package on the Debian base runs both. Building either from source would put
  two toolchains in the release path and buy nothing an operator can see.
- **Shipping the runner in the same image.** It needs the Docker socket and `git`; the
  forge image has neither, and giving it the socket would hand every request path
  root-equivalent access to the host.
- **A separate `enroute` sidecar the operator wires up.** That is the shape this record
  replaces.
