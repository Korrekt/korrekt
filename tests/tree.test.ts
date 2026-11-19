import { describe, expect, test } from "bun:test";

import type { EnrouteClient } from "../src/enroute/api/client";
import { readTreeModes } from "../src/enroute/git/tree";

const ROOT = "a".repeat(40);
const SUB = "b".repeat(40);
const BLOB = "c".repeat(40);

/** Git tree entry: `<mode> <name>\0<20 raw oid bytes>`. */
function entry(mode: string, name: string, oid: string): Uint8Array {
  const head = new TextEncoder().encode(`${mode} ${name}\0`);
  const raw = new Uint8Array(head.length + 20);
  raw.set(head, 0);
  raw.set(
    Uint8Array.from(oid.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16))),
    head.length,
  );
  return raw;
}

function tree(...entries: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(entries.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of entries) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function client(): EnrouteClient {
  return {
    async getRepository() {
      return {
        key: "acme/widgets",
        defaultBranch: "refs/heads/main",
        objectFormat: "sha1" as const,
      };
    },
    async listCommits() {
      return {
        commits: [
          {
            id: ROOT,
            parentIds: [],
            treeId: ROOT,
            author: { name: "A", email: "a@example.com" },
            committer: { name: "A", email: "a@example.com" },
            summary: "root",
            body: "",
          },
        ],
        nextPageToken: "",
      };
    },
    async getObject(_key: string, objectId: string) {
      if (objectId === ROOT) {
        return {
          header: { kind: "tree" as const, size: 0 },
          data: tree(
            entry("100755", "run.sh", BLOB),
            entry("120000", "link", BLOB),
            entry("40000", "src", SUB),
          ),
        };
      }
      if (objectId === SUB) {
        return {
          header: { kind: "tree" as const, size: 0 },
          data: tree(entry("100644", "index.ts", BLOB)),
        };
      }
      throw new Error("unexpected object");
    },
  } as unknown as EnrouteClient;
}

describe("readTreeModes", () => {
  test("recurses into subtrees and keeps executable and symlink modes", async () => {
    const modes = await readTreeModes(client(), "acme/widgets", "a".repeat(40));

    expect(Object.fromEntries(modes)).toEqual({
      "run.sh": "executable",
      link: "symlink",
      "src/index.ts": "regular",
    });
  });
});
