# The production image: one container that runs the whole forge.
#
# An operator runs this image and nothing else. Enroute, the store, the proxy and the
# app move together, because a substrate upgraded on its own can change a storage
# format underneath the app that reads it. The versions below are the same pins
# compose.yaml uses; tests/deploy.test.ts refuses a file that disagrees.
#
#   docker build -f deploy/Dockerfile -t ghcr.io/korrekt/korrekt:dev .
#   docker run -d --name korrekt -p 80:80 -p 443:443 -v korrekt:/data \
#     -e KORREKT_PUBLIC_URL=https://git.example.com ghcr.io/korrekt/korrekt:dev

ARG BUN_VERSION=1.4.5
ARG ENROUTE_VERSION=0.4.2
ARG RQLITE_VERSION=10.7.4
ARG CADDY_VERSION=2.11.9
ARG KORREKT_VERSION=dev

FROM oven/bun:${BUN_VERSION} AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:${BUN_VERSION} AS app
WORKDIR /app
ENV NODE_ENV=production
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json bun.lock tsconfig.json ./
COPY src ./src
COPY docs ./docs
COPY scripts ./scripts
COPY deploy ./deploy

# The binaries the app talks to. Each is taken from its own published image at the tag
# compose.yaml pins, so the release and the development stack cannot drift apart.
FROM ghcr.io/enroute-sh/enroute:${ENROUTE_VERSION} AS enroute
FROM rqlite/rqlite:${RQLITE_VERSION} AS rqlite
FROM caddy:${CADDY_VERSION}-alpine AS caddy

FROM app AS release
ARG BUN_VERSION
ARG ENROUTE_VERSION
ARG RQLITE_VERSION
ARG CADDY_VERSION
ARG KORREKT_VERSION

# rqlite ships a musl-linked binary and this base is Debian; the loader is the one
# package it needs. Caddy and Enroute are not packaged here at all: a forge that ships
# its own Git would be the thing this project exists not to be (D1).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates musl \
  && rm -rf /var/lib/apt/lists/*

COPY --from=enroute /usr/local/bin/enroute /usr/local/bin/enroute
COPY --from=rqlite /bin/rqlited /usr/local/bin/rqlited
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy

RUN mkdir -p /etc/korrekt \
  && printf '{"korrekt":"%s","enroute":"%s","rqlite":"%s","caddy":"%s","bun":"%s"}\n' \
    "${KORREKT_VERSION}" "${ENROUTE_VERSION}" "${RQLITE_VERSION}" "${CADDY_VERSION}" "${BUN_VERSION}" \
    > /etc/korrekt/versions.json

# The user the container runs as. A fixed uid keeps the owner of /data the same on every
# machine, and 10001 is above the range a distribution hands out, so it cannot collide
# with an account a base image already has. Everything the container writes lives under
# /data. The proxy binds 80 and 443 without root: the Caddy binary carries
# cap_net_bind_service from the official image, the COPY above keeps that file capability,
# and a container runtime starts the unprivileged port range at 0 as a second reason.
RUN useradd --uid 10001 --user-group --no-create-home --home-dir /data \
    --shell /usr/sbin/nologin korrekt \
  && mkdir -p /data \
  && chown korrekt:korrekt /data

USER korrekt

LABEL org.opencontainers.image.title="Korrekt" \
  org.opencontainers.image.description="An independent Git forge, in one container" \
  org.opencontainers.image.source="https://github.com/Korrekt/korrekt" \
  org.opencontainers.image.version="${KORREKT_VERSION}" \
  org.opencontainers.image.licenses="MIT"

# The store, the objects, uploads, certificates and generated secrets.
VOLUME ["/data"]

# The proxy. Enroute's Git and API ports bind loopback and are never published (rule 2).
EXPOSE 80 443

# Liveness only: the app answering is not the same as the proxy being reachable, and a
# proxy that cannot get a certificate should be visible in its own logs, not here.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD bun -e "const r = await fetch('http://127.0.0.1:13000/healthz'); process.exit(r.ok ? 0 : 1)"

STOPSIGNAL SIGTERM
CMD ["bun", "deploy/start.ts"]
