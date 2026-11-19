import type { Hono } from "hono";

import type { EnrouteCommit } from "../../enroute/api/objects";
import { diffLines, splitLines } from "../../lib/diff";
import {
  apiUrl,
  htmlUrl,
  loadRepo,
  readCommit,
  resolveRef,
  sendJson,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

const MAX_COMMITS = 100;
const MAX_LINES = 5000;
const MAX_BYTES = 512 * 1024;
const MAX_TREE_ENTRIES = 50_000;

interface FileAtCommit {
  text: string;
  lines: string[];
}

async function fileAt(
  deps: ApiDeps,
  key: string,
  commit: EnrouteCommit,
  path: string,
): Promise<FileAtCommit | undefined> {
  const tree = await deps.enroute.listTree(key, commit.id);
  if (tree.entries.length > MAX_TREE_ENTRIES) {
    throw new Error("tree is too large to blame");
  }
  const entry = tree.entries.find(
    (candidate) => candidate.path === path && candidate.kind === "blob",
  );
  if (!entry) return undefined;

  const object = await deps.enroute.getObject(key, entry.objectId, {
    maxBytes: MAX_BYTES,
  });
  if (object.header.kind !== "blob") return undefined;
  if (object.data.subarray(0, 8000).includes(0)) {
    throw new Error("binary file");
  }
  const text = new TextDecoder().decode(object.data);
  return { text, lines: splitLines(text) };
}

function commitJson(deps: ApiDeps, key: string, commit: EnrouteCommit) {
  const timestamp = commit.committer.timestamp ?? commit.author.timestamp ?? 0;
  return {
    sha: commit.id,
    node_id: `C_${commit.id}`,
    url: apiUrl(deps, `/repos/${key}/commits/${commit.id}`),
    html_url: htmlUrl(deps, `/${key}/commit/${commit.id}`),
    author: {
      login: commit.author.name,
      name: commit.author.name,
      email: commit.author.email,
      date: new Date(timestamp * 1000).toISOString(),
    },
    committer: {
      name: commit.committer.name,
      email: commit.committer.email,
      date: new Date(
        (commit.committer.timestamp ?? commit.author.timestamp ?? 0) * 1000,
      ).toISOString(),
    },
    message: commit.body ? `${commit.summary}\n\n${commit.body}` : commit.summary,
  };
}

export function registerBlameRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/blame/:ref/*", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const marker = `/${loaded.key}/blame/`;
    const index = c.req.path.indexOf(marker);
    const tail = index === -1 ? "" : c.req.path.slice(index + marker.length);
    const slash = tail.indexOf("/");
    const ref = decodeURIComponent(slash === -1 ? tail : tail.slice(0, slash));
    const path = decodeURIComponent(slash === -1 ? "" : tail.slice(slash + 1));
    if (!ref || !path) return c.json({ message: "Not Found" }, 404);

    const resolved = await resolveRef(deps, loaded.key, ref);
    if (!resolved) return c.json({ message: "Not Found" }, 404);

    let head = await readCommit(deps, loaded.key, resolved.sha);
    if (!head) return c.json({ message: "Not Found" }, 404);

    const headFile = await fileAt(deps, loaded.key, head, path).catch((error) => {
      if (error instanceof Error) return undefined;
      throw error;
    });
    if (!headFile) return c.json({ message: "Not Found" }, 404);
    if (headFile.lines.length > MAX_LINES) {
      return c.json({ message: "File has too many lines to blame" }, 422);
    }

    const commits = new Map<string, EnrouteCommit>([
      [head.id, head],
    ]);
    const result = headFile.lines.map((content, index) => ({
      content,
      lineNumber: index + 1,
      commitId: head.id,
    }));

    let current = head;
    let currentLines = headFile.lines;
    let tracked = new Map<number, number[]>(
      currentLines.map((_, index) => [index, [index]]),
    );

    for (let depth = 0; depth < MAX_COMMITS && tracked.size > 0; depth++) {
      const parentId = current.parentIds[0];
      if (!parentId) break;
      let parent = commits.get(parentId);
      if (!parent) {
        parent = await readCommit(deps, loaded.key, parentId);
        if (!parent) break;
        commits.set(parent.id, parent);
      }

      const parentFile = await fileAt(deps, loaded.key, parent, path).catch(() => undefined);
      if (!parentFile) break;

      const ops = diffLines(parentFile.text, currentLines.join("\n"));
      const nextTracked = new Map<number, number[]>();
      let oldIndex = 0;
      let newIndex = 0;
      for (const op of ops) {
        if (op.type === "equal") {
          const origins = tracked.get(newIndex);
          if (origins) {
            nextTracked.set(oldIndex, origins);
            for (const origin of origins) {
              const line = result[origin];
              if (line) line.commitId = parent.id;
            }
          }
          oldIndex++;
          newIndex++;
        } else if (op.type === "delete") {
          oldIndex++;
        } else {
          newIndex++;
        }
      }

      current = parent;
      currentLines = parentFile.lines;
      tracked = nextTracked;
    }

    const lines = result.map((line) => {
      const commit = commits.get(line.commitId) ?? head;
      return {
        line_number: line.lineNumber,
        content: line.content,
        commit_sha: commit.id,
        commit: commitJson(deps, loaded.key, commit),
      };
    });

    const ranges: Array<{
      start_line: number;
      end_line: number;
      commit: ReturnType<typeof commitJson>;
    }> = [];
    for (const line of lines) {
      const last = ranges[ranges.length - 1];
      if (last && last.commit.sha === line.commit_sha) {
        last.end_line = line.line_number;
      } else {
        ranges.push({
          start_line: line.line_number,
          end_line: line.line_number,
          commit: line.commit,
        });
      }
    }

    return sendJson(c, {
      ranges,
      lines,
      commit: commitJson(deps, loaded.key, head),
    });
  });
}
