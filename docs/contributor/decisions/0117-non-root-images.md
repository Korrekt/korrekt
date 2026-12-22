# 0117 — The images run as a non-root user

- **Status:** Accepted (supersedes the root-user point of [0116](./0116-one-image-is-the-deployment.md))
- **Supersedes:** the point in [0116](./0116-one-image-is-the-deployment.md) that says the image
  runs as root, as appliance containers do
- **Date:** 2026-12-22

## Context

[0116](./0116-one-image-is-the-deployment.md) made the whole forge one container and ran it as
root because the proxy binds 80 and 443. Root is every scanner's baseline finding, and it turns
any bug in the app, the store or the Git server into root inside the box.

## Decision

Both published images run as a user named `korrekt`, uid 10001, created in the image.

- `/data` is owned by that user, and everything the container writes is owned by it.
- The proxy still binds 80 and 443 without root. The official Caddy image sets
  `cap_net_bind_service` on its binary, and the `COPY` that brings it into this image keeps the
  file capability; container runtimes also start the unprivileged port range at 0, which is the
  second reason and not the only one.
- The runner reaches the Docker socket through the host's `docker` group with `--group-add`.
- One uid across both images, so a volume they share has one owner.

## Consequences

- A fresh named volume takes its owner from the image, while a host directory bind-mounted at
  `/data` has to be chowned to `10001:10001`.
- A volume created by an earlier root-running image needs a one-time
  `chown -R 10001:10001 /data` as root, and there are no deployments yet.
- CI steps still run as root inside their own containers on the host's daemon, while the runner
  process itself is unprivileged.
- `tests/deploy.test.ts` fails if either image ends as root.
