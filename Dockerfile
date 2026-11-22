FROM oven/bun:1 AS base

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

# A fingerprint of the code in this image, recorded where the app can read it and show it.
# "Is this page stale?" is not a question anyone should answer by guessing: the value is
# printed on every page, so comparing it with `bun run build` output in the checkout says
# exactly whether the browser, the container or the reader is the one behind.
RUN find src docs -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-12 > build.txt

ENV NODE_ENV=production
EXPOSE 3000

# No framework CLI in between, so Bun is the runtime by construction (D15).
FROM base AS app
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
# the constraint is compatibility, not a literal to pin here.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gnupg \
  && install -m 0755 -d /etc/apt/keyrings \
  && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
  && chmod a+r /etc/apt/keyrings/docker.asc \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
     > /etc/apt/sources.list.d/docker.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends docker-ce-cli \
  && apt-get purge -y gnupg \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*
CMD ["bun", "src/runner/index.ts"]
