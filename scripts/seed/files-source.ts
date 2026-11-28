export const SOURCE_FILES: Record<string, string> = {
  "src/hooks.ts": `export interface HookOutcome {
  allow: boolean;
  reason?: string;
}

const RETENTION_SECONDS = 300;

export function verifyTimestamp(created: number, now: number): HookOutcome {
  if (created <= 0) return { allow: false, reason: "created is not a timestamp" };
  if (Math.abs(now - created) > RETENTION_SECONDS) {
    return { allow: false, reason: "the signature is outside the window" };
  }
  return { allow: true };
}

export function failsClosed(outcome: HookOutcome): boolean {
  return !outcome.allow;
}
`,

  "src/policy.ts": `import { verifyTimestamp, type HookOutcome } from "./hooks";

export interface PushFacts {
  repository: string;
  branch: string;
  created: number;
}

export function decidePush(facts: PushFacts, now: number): HookOutcome {
  const fresh = verifyTimestamp(facts.created, now);
  if (!fresh.allow) return fresh;
  if (facts.branch === "refs/heads/main" && facts.repository === "") {
    return { allow: false, reason: "an empty repository key is not a repository" };
  }
  return { allow: true };
}
`,

  "src/store.ts": `export interface RefRow {
  name: string;
  objectId: string;
}

const refs = new Map<string, RefRow>();

export function putRef(row: RefRow): void {
  refs.set(row.name, row);
}

export function listRefs(prefix = "refs/heads/"): RefRow[] {
  return [...refs.values()]
    .filter((row) => row.name.startsWith(prefix))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function reset(): void {
  refs.clear();
}
`,

  "src/search.ts": `import type { RefRow } from "./store";

export function findRef(rows: RefRow[], needle: string): RefRow[] {
  const query = needle.trim().toLowerCase();
  if (!query) return [];
  return rows.filter((row) => row.name.toLowerCase().includes(query));
}
`,

  "src/cache.ts": `const entries = new Map<string, { value: string; expires: number }>();

export function get(key: string, now: number): string | undefined {
  const found = entries.get(key);
  if (!found) return undefined;
  if (found.expires <= now) {
    entries.delete(key);
    return undefined;
  }
  return found.value;
}

export function put(key: string, value: string, expires: number): void {
  entries.set(key, { value, expires });
}

export function clear(): void {
  entries.clear();
}
`,

  "src/health.ts": `export interface Health {
  ok: boolean;
  detail: string;
}

export async function probeObjectStore(read: () => Promise<boolean>): Promise<Health> {
  try {
    const readable = await read();
    return readable
      ? { ok: true, detail: "the bucket answers a read" }
      : { ok: false, detail: "the bucket refused a read" };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}
`,

  "docs/architecture.md": `# Architecture

The proxy terminates TLS. Enroute serves Git smart HTTP, stores objects and holds refs.
Korrekt answers the signed hooks and owns identity, policy and review state.

A merge is a commit Korrekt pushes. \`UpdateRefs\` runs no \`pre_receive\`, so a ref move
would skip every policy rule; the push path is the only way a branch lands.

## The request path

1. A Git request reaches Enroute.
2. Enroute calls \`authorize\`. An unknown repository is \`DENIAL_NOT_FOUND\`.
3. The push reaches \`pre_receive\`.
4. Korrekt verifies the signature over the configured URL and the content digest.
5. \`post_receive\` reconciles what landed.
`,

  "docs/deployment.md": `# Deployment

The stack is four containers: Enroute, the store, the app and the proxy. Enroute's
\`8080\` and \`50051\` are never published; it terminates no TLS and authenticates no
caller.

## The pin

The Enroute tag is pinned in \`compose.yaml\`. A minor release may change the storage
format, so read the notes before moving it. \`latest\` moves without asking.

## Backup

The store has its own snapshot. Git objects and refs live in Enroute's volume, and a
store restored without them describes repositories whose code is gone.
`,

  "docs/hooks.md": `# Hooks

Enroute signs the exact bytes it sends. Read the body once, as bytes; re-encoding
breaks every call and surfaces as a bare 400.

- Verify against \`ENROUTE_HOOKS_URL\`, never the arriving \`Host\`.
- Verify the \`Content-Digest\` against the bytes yourself.
- Accept only \`("@method" "@authority" "@path" "content-digest")\`.
- Take the algorithm from the key, never from \`alg\` in the message.
- Every failure fails the Git request. That is correct.
`,

  "docs/security-model.md": `# Security model

| Component | Trusted for | Not trusted for |
| --- | --- | --- |
| Proxy | TLS, client address | authentication |
| Enroute | objects, refs, smart HTTP | authorization |
| Store | durable state, ordering | — |
| IdP | an email and groups | repository permissions |

A token is a ceiling under the account, never a widening. An audit record is written in
the same transaction as the mutation; a successful mutation with no record does not
exist.
`,

  "tests/hooks.test.ts": `import { expect, test } from "bun:test";
import { verifyTimestamp } from "../src/hooks";

test("a changed body is refused", () => {
  expect(verifyTimestamp(0, 1_700_000_000).allow).toBe(false);
});

test("a timestamp outside the window is refused", () => {
  expect(verifyTimestamp(1_700_000_000, 1_700_000_999).allow).toBe(false);
});

test("a fresh timestamp is allowed", () => {
  expect(verifyTimestamp(1_700_000_000, 1_700_000_030).allow).toBe(true);
});
`,

  "tests/policy.test.ts": `import { expect, test } from "bun:test";
import { decidePush } from "../src/policy";

test("an empty repository key is refused", () => {
  const outcome = decidePush(
    { repository: "", branch: "refs/heads/main", created: 1_700_000_000 },
    1_700_000_010,
  );
  expect(outcome.allow).toBe(false);
});

test("a fresh push is allowed", () => {
  const outcome = decidePush(
    { repository: "octocat/enroute-041", branch: "refs/heads/main", created: 1_700_000_000 },
    1_700_000_010,
  );
  expect(outcome.allow).toBe(true);
});
`,

  "tests/store.test.ts": `import { expect, beforeEach, test } from "bun:test";
import { listRefs, putRef, reset } from "../src/store";

beforeEach(() => reset());

test("refs list in name order", () => {
  putRef({ name: "refs/heads/main", objectId: "a" });
  putRef({ name: "refs/heads/feat/hooks", objectId: "b" });
  expect(listRefs().map((row) => row.name)).toEqual([
    "refs/heads/feat/hooks",
    "refs/heads/main",
  ]);
});
`,
};
