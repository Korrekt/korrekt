# Installation

Korrekt ships as one container. It carries the application, the Git server, the store and
the proxy, and an operator runs it with one command and one address. Nothing runs on the
host, and nothing underneath is configured, pinned or upgraded separately: the image tag
is the unit.

> **Korrekt is under development.** The store's schema and the Git storage format are not
> stable, and a later image may refuse a volume an earlier one wrote. Use it
> to evaluate, to develop against, or on data you can afford to lose. See
> [Developing Korrekt](../contributor/development.md) for the stack the maintainers run, and
> [0116](../contributor/decisions/0116-one-image-is-the-deployment.md) for why the
> container is shaped this way.

## Requirements

- Docker or Podman with a working `docker run`
- One volume for the whole instance. Docker creates it on the first run
- A hostname that resolves to the host, and ports 80 and 443 reachable from the
  internet if you want Caddy to obtain a certificate
- Roughly 1 GB of RAM

No bucket, no second container and no certificate file are required. Uploads fall back to
the volume, which is the single-node shape
([0024](../contributor/decisions/0024-file-storage.md)); with a bucket configured, a
replica owns no file state, and nothing in this image needs that.

## Run it

```sh
docker run -d --name korrekt \
  -p 80:80 -p 443:443 \
  -v korrekt:/data \
  -e KORREKT_PUBLIC_URL=https://git.example.com \
  -e KORREKT_TLS_EMAIL=ops@example.com \
  ghcr.io/korrekt/korrekt:0.0.261222221304
```

`KORREKT_PUBLIC_URL` is the address people type. It is the only required variable: it
builds every clone URL, every cookie and the link `gh` derives its API calls from.
`KORREKT_TLS_EMAIL` is Caddy's ACME contact and is optional.

The tag is the version: `0.0.YYMMDDHHMMSS` in UTC, so it sorts in time order and never
repeats. There is no `latest`; the newest release is the largest tag.

Before the first release is published, build the image from a checkout and use that tag:

```sh
docker build -f deploy/Dockerfile -t korrekt/korrekt:dev .
```

## What the container runs

| Inside         | Does                                     |
| -------------- | ---------------------------------------- |
| the app        | REST, GraphQL, pages, the hook endpoint  |
| the Git server | smart HTTP, objects, refs                |
| the store      | review state, one rqlite node            |
| the proxy      | TLS and routing, the only published port |

The Git server, the store and the proxy are not configured by the operator, and their ports
are not published. They bind loopback, and so does the app: the proxy is the only thing a
client can reach. Their configuration and the Caddyfile are written into `/data` on every start
and overwritten, so an edit there is not a setting.

## The first sign-in

The first boot mints one administrator token and writes it to
`/data/secrets/admin-token` with mode `0600`. It is not printed to the log, because logs
are usually shipped somewhere:

```sh
docker exec korrekt cat /data/secrets/admin-token
```

Use it as a bearer token, or hand it to `gh`:

```sh
docker exec korrekt cat /data/secrets/admin-token |
  gh auth login --with-token --hostname git.example.com
```

It expires after 30 days and can be revoked like any other access token. Create a real
account under **Admin → Identity** and mint yourself a token under **Settings → Access
tokens**, then revoke the bootstrap one. An identity provider configured with
`KORREKT_OIDC_ISSUER` and its client credentials offers a sign-in button on the same page.

## The volume

One volume, mounted at `/data`, holds everything that is not in Git:

| Path       | Contains                                            |
| ---------- | --------------------------------------------------- |
| `rqlite/`  | the store: issues, pulls, reviews, accounts, policy |
| `git/`     | Git objects, refs and the storage's own state       |
| `app/`     | uploads when no bucket is configured                |
| `caddy/`   | certificates and their renewal state                |
| `secrets/` | the generated keys listed below                     |

Secrets are created once and reused, so a restart never invalidates a session, a runner
token or a hook: `token-secret`, `session-secret`, `hooks-signing-key.pem` with its public
half, and `oidc-signing-key.pem` for CI job tokens. Back up the whole volume; the backup
procedure in [Operations](./operations.md) covers what a consistent copy needs.

The container runs as uid `10001`. A named volume takes that owner from the image the
first time it is used; a host directory bind-mounted at `/data` has to be owned by it
(`chown -R 10001:10001`).

## TLS

`https://` in `KORREKT_PUBLIC_URL` means Caddy obtains and renews the certificate, and
redirects HTTP to HTTPS. Ports 80 and 443 must reach the container.

The container runs unprivileged and still opens those ports: Caddy's binary carries
`cap_net_bind_service`, and container runtimes start the unprivileged port range at 0
([0117](../contributor/decisions/0117-non-root-images.md)). A sandbox that leaves
`net.ipv4.ip_unprivileged_port_start` above the port and strips the capability or blocks
privilege escalation, as hardened Kubernetes does, takes both reasons away. The proxy then
exits with `bind: permission denied`, and the container stops after its retries, while a
health check that only tests the app still calls it healthy for a moment. Lower the sysctl
to 0 there, or use an `http://` address on a high port behind another proxy as below.

`http://` in `KORREKT_PUBLIC_URL` means the container serves plain HTTP on the port in the
URL, for a deployment behind a load balancer or another reverse proxy:

```sh
docker run -d -p 8080:8080 -v korrekt:/data \
  -e KORREKT_PUBLIC_URL=http://git.internal.example:8080 \
  ghcr.io/korrekt/korrekt:0.0.261222221304
```

The proxy in front must send the original `Host` header and allow push bodies of the size
you expect. Everything else the app needs, it takes from `KORREKT_PUBLIC_URL`.

## Your first repository

A push cannot create a repository. Create it in the web interface under your account, or
with `POST /api/v3/user/repos`, then push to the key it was given. A push to a key that
does not exist is refused rather than quietly creating one.

## Importing an existing instance

If you are replacing a Forgejo, Gitea or GitHub repository, Korrekt can copy its Git
history, issues, pulls, comments, labels, milestones and reviews. It is a one-way,
administrator-run CLI, and the first run should be a dry run: it lists every author
that has no entry in your map and writes nothing.

```sh
docker exec -i korrekt bun scripts/import.ts \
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

Pull the next tag and start a container on the same volume. Tags are timestamps in UTC, so
the next one is the largest one:

```sh
docker rm -f korrekt
docker run -d --name korrekt ... ghcr.io/korrekt/korrekt:0.0.261222221304
```

The app migrates on boot under a store-side lock, and it refuses to serve a store a newer
image wrote rather than guessing. That is the whole procedure: the image carries the store
and the Git server, so there is no second tag to move and no compatibility matrix to read.

A rollback is a downgrade, and a downgrade is not supported. Restore the volume from the
backup taken before the upgrade instead; [Operations](./operations.md#upgrades) says what
a consistent copy needs.

## CI

Korrekt does not run jobs itself, and the forge image carries neither `git` nor the Docker
CLI. A runner is a second container, the way `gitlab-runner` is separate from `gitlab-ce`:

```sh
docker run -d --name korrekt-runner \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /var/lib/korrekt-runner:/var/lib/korrekt-runner \
  --group-add "$(stat -c '%g' /var/run/docker.sock)" \
  -e KORREKT_URL=https://git.example.com \
  -e KORREKT_RUNNER_REPO=acme/widgets \
  -e KORREKT_RUNNER_TOKEN=<runner credential> \
  -e KORREKT_RUNNER_WORKSPACE_ROOT=/var/lib/korrekt-runner \
  ghcr.io/korrekt/korrekt-runner:0.0.261222221304
```

Use the same tag as the forge: the two are released together, so they cannot disagree about
the lease protocol. The runner needs the Docker socket because each step runs in its own
container on the host's daemon, and that is exactly the access the forge must not have.

A step mounts the job's checkout by its path, and the daemon resolves that path on the
host rather than inside the worker: the workspace directory has to be the same one on both
sides of the socket. The volume above and `KORREKT_RUNNER_WORKSPACE_ROOT` give it that,
and the host directory must exist and be writable by uid `10001`
(`mkdir -p /var/lib/korrekt-runner && chown 10001:10001 /var/lib/korrekt-runner`). A worker
running directly on the host needs neither; the system temp directory is its workspace
root.

Both images run as an unprivileged user, uid `10001` (`korrekt`), and the runner reaches
the socket through its group: `--group-add` above is the socket's own gid, which differs
from host to host. Without it the worker starts and cannot run a step.

After the job the workspace is removed by a short container run of the job's own image as
root, because files a step wrote in a subdirectory belong to the step's user. That image is
already local from the job, so the removal needs no pull.

Mint the credential with `POST /api/v3/repos/<owner>/<repo>/runner/token` from an
administrator session. A runner token can read and lease jobs and nothing else, and it
names exactly one repository, which is why `KORREKT_RUNNER_REPO` is required beside it:
one runner container serves one repository.

Before the first release is published, build both images from a checkout:

```sh
docker build -f deploy/Dockerfile -t korrekt/korrekt:dev .
docker build --target runner -t korrekt/korrekt-runner:dev .
```
