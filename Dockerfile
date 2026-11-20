FROM oven/bun:1

WORKDIR /app

# Dependencies first, so source edits do not invalidate the install layer.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY dev ./dev
COPY tests ./tests

ENV NODE_ENV=production
EXPOSE 3000

# No framework CLI in between, so Bun is the runtime by construction (D15).
CMD ["bun", "src/index.ts"]
