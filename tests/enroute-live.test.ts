import { expect, test } from "bun:test";

import { createEnrouteClient } from "../src/enroute/api/client";

/**
 * Opt in against a disposable Enroute container:
 *
 *   KORREKT_INTEGRATION=1 KORREKT_GRPC_ADDRESS=127.0.0.1:50051 bun test tests/enroute-live.test.ts
 *
 * The default suite must never require Docker or a network port.
 */
const enabled = process.env.KORREKT_INTEGRATION === "1";
const address = process.env.KORREKT_GRPC_ADDRESS ?? "127.0.0.1:50051";
const live = enabled ? test : test.skip;

live(
  "creates, commits, reads and deletes a repository",
  async () => {
    const client = createEnrouteClient({ address, timeoutMs: 10_000 });
    const key = `korrekt-live/${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

    try {
      const created = await client.createRepository({
        key,
        defaultBranch: "refs/heads/main",
      });
      expect(created.key).toBe(key);

      const all = await client.listAllRepositories("korrekt-live/");
      expect(all.some((repo) => repo.key === key)).toBe(true);

      const content = new TextEncoder().encode("# live\n");
      const commit = await client.createCommit({
        key,
        branch: "refs/heads/main",
        expectedOldCommit: { absent: true },
        message: "Initial commit",
        author: { name: "Live Test", email: "live@example.com" },
        changes: [{ path: "README.md", put: { content } }],
      });
      expect(commit.commitId).toHaveLength(40);

      const refs = await client.listRefs(key);
      expect(refs.refs.some((ref) => ref.name === "refs/heads/main")).toBe(true);

      const tree = await client.listTree(key, commit.commitId);
      const readme = tree.entries.find((entry) => entry.path === "README.md");
      expect(readme).toBeDefined();

      const object = await client.getObject(key, readme?.objectId ?? "");
      expect(new TextDecoder().decode(object.data)).toBe("# live\n");

      const diff = await client.diffCommit(key, commit.commitId);
      expect(diff.changes.some((change) => change.path === "README.md")).toBe(true);
    } finally {
      await client.deleteRepository(key).catch(() => {});
      client.close();
    }
  },
  30_000,
);
