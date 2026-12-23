# The release images pin the runtime; deploy/Dockerfile must name the same version, and
# tests/deploy.test.ts fails when the two disagree. A worker that ran a different Bun from
# the app it leases work from would be a second runtime to debug.
ARG BUN_VERSION=1.5.0

FROM oven/bun:${BUN_VERSION} AS base

WORKDIR /app

# Dependencies first, so source edits do not invalidate the install layer.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
COPY docs ./docs
COPY scripts ./scripts
COPY dev ./dev
COPY tests ./tests

ENV NODE_ENV=production

# The same uid as the release image (deploy/Dockerfile), so a volume written by one of
# the two is owned by the same user the other runs as. /data is created here so a named
# volume mounted on it takes this owner rather than root's.
RUN useradd --uid 10001 --user-group --no-create-home --home-dir /data \
    --shell /usr/sbin/nologin korrekt \
  && mkdir -p /data \
  && chown korrekt:korrekt /data

# No framework CLI in between, so Bun is the runtime by construction (D15).
FROM base AS app
EXPOSE 3000
CMD ["bun", "src/index.ts"]

# The worker needs `git` to check a commit out; the app does not, and a forge that ships
# its own Git is the thing this project exists not to be. A separate stage keeps the extra
# packages — and the argument that follows from them — out of the app image.
FROM base AS runner
# `git` checks the commit out; `docker` starts one container per step, through the host's
# socket. Both are the worker's own tools — the app image has neither.
#
# The CLI comes from Docker's repository rather than Debian's `docker.io`, which drags in
# a daemon this image must never run. Its version tracks the host daemon it talks to, so
# the constraint is compatibility, not a literal to pin here. The repository's signing key
# is fetched over TLS and then checked against Docker's published fingerprint, so a
# substituted key fails the build instead of signing a package apt would trust.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gnupg \
  && install -m 0755 -d /etc/apt/keyrings \
  && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
  && gpg --show-keys --with-fingerprint /etc/apt/keyrings/docker.asc \
     | grep -q "9DC8 5822 9FC7 DD38 854A  E2D8 8D81 803C 0EBF CD88" \
  && chmod a+r /etc/apt/keyrings/docker.asc \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
     > /etc/apt/sources.list.d/docker.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends docker-ce-cli \
  && apt-get purge -y gnupg \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*

# The worker runs as the unprivileged user. The Docker socket it mounts belongs to the
# host's docker group, whose gid differs per machine, so that group is added when the
# container starts (`--group-add`, docs/admin/installation.md); without it the worker
# starts and cannot run a step. Mounting the socket is already host root, so this is the
# image not running as root on top of that, not a boundary the socket does not cross.
USER korrekt
CMD ["bun", "src/runner/index.ts"]
