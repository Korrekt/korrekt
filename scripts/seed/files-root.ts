export const ROOT_FILES: Record<string, string> = {
  "README.md": `# enroute-041

A reference deployment of Enroute 0.4.1 with Korrekt answering its signed hooks.

Enroute serves Git smart HTTP, stores objects and holds refs. Korrekt owns identity,
policy and review state. This repository is the deployment that proves the seam: the
hook URL, the signing key mount and the policy flags live together here.

## Quick start

\`\`\`sh
cp .env.example .env
docker compose up -d
curl -s http://github.localhost/healthz
\`\`\`

A push never creates a repository. Create it through the API first, then push to the
key it was given.

## What is here

- \`compose.yaml\` — Enroute, the store, the app and the proxy.
- \`src/\` — the hook receiver, policy and the small store client.
- \`docs/\` — the deployment and security notes that travel with the pin.
- \`tests/\` — the hook path is security-critical, so it is never exempt.

## The pin

The Enroute tag and the Korrekt schema move together. Read the release notes before
changing either, and never use \`latest\`.
`,

  "compose.yaml": `name: enroute-041

services:
  enroute:
    image: ghcr.io/enroute-sh/enroute:0.4.1
    command: >
      dev --dir /data --host 0.0.0.0
      --hooks http://app:3000/api/enroute/hooks
      --enable authorize,visible_refs,pre_receive,post_receive
    volumes:
      - enroute-data:/data

  rqlite:
    image: rqlite/rqlite:10.7.4
    command: -node-id 1 -http-addr 0.0.0.0:4001 -raft-addr 0.0.0.0:4002
    volumes:
      - rqlite-data:/rqlite/file

  app:
    build: .
    depends_on:
      - enroute
      - rqlite
    environment:
      KORREKT_STORE_URL: http://rqlite:4001
      ENROUTE_GRPC: enroute:50051
      ENROUTE_HOOKS_URL: http://app:3000/api/enroute/hooks
      ENROUTE_HOOK_PUBKEY: /keys/hooks-signing-key.pub.pem
    volumes:
      - enroute-data:/keys:ro

volumes:
  enroute-data:
  rqlite-data:
`,

  Caddyfile: `http://github.localhost {
	handle /api/* {
		reverse_proxy app:3000
	}

	@git path_regexp git ^/.+/(info/refs|git-upload-pack|git-receive-pack)$
	handle @git {
		reverse_proxy enroute:8080
	}

	handle {
		reverse_proxy app:3000
	}
}
`,

  Dockerfile: `FROM oven/bun:1
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
EXPOSE 3000
CMD ["bun", "src/index.ts"]
`,

  "package.json": `{
  "name": "enroute-041",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "bun src/index.ts",
    "test": "bun test"
  },
  "dependencies": {
    "hono": "^4.9.0"
  }
}
`,

  "tsconfig.json": `{
  "compilerOptions": {
    "target": "ESNext",
    "module": "Preserve",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "types": ["bun"]
  },
  "include": ["src", "tests"]
}
`,

  ".gitignore": `node_modules/
.env
data/
*.log
`,

  "probe.txt": `object-store: readable
refs: 12
last-probe: 2026-11-28T09:41:00Z
`,

  "korrekt/notes.md": `# Notes for the Korrekt pin

- Hook URL is verified against \`ENROUTE_HOOKS_URL\`, never the arriving Host.
- A failing hook fails the Git request; that is the intended failure.
- The public key is mounted read-only from Enroute's data volume.
`,

  ".github/workflows/ci.yml": `name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bun test
      - run: bun check
`,
};
