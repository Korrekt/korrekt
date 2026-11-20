/**
 * Reading the pipeline out of a commit.
 *
 * Both the API (a manual run) and the push trigger need the same file from the same
 * place, and neither may guess: the pipeline is whatever the commit says it is.
 */

import type { ApiDeps } from "../api/v3/helpers";
import { log } from "../lib/logger";
import { parsePipeline, type Pipeline } from "./config";

/** Where the pipeline lives. One constant, so a rename is one change. */
export const PIPELINE_PATH = ".korrekt/ci.yml";

/** Reads a file at a commit by walking one tree level at a time. */
export async function fileAtCommit(
  deps: ApiDeps,
  key: string,
  commitId: string,
  path: string,
): Promise<string | undefined> {
  const segments = path.split("/");
  let current = commitId;

  for (const [index, segment] of segments.entries()) {
    const last = index === segments.length - 1;
    const tree = await deps.enroute.listTree(key, current);
    const entry = tree.entries.find(
      (candidate) => candidate.path === segment && candidate.kind === (last ? "blob" : "tree"),
    );
    if (!entry) return undefined;

    if (last) {
      const object = await deps.enroute.getObject(key, entry.objectId, { maxBytes: 256 * 1024 });
      if (object.header.kind !== "blob") return undefined;
      return new TextDecoder().decode(object.data);
    }

    // A subtree's tree id is the entry's object id.
    current = entry.objectId;
  }

  return undefined;
}

export type PipelineAtCommit =
  | { kind: "parsed"; pipeline: Pipeline }
  | { kind: "missing" }
  | { kind: "invalid"; errors: string[] }
  /** Enroute could not be read at all: distinct from "this commit has no pipeline". */
  | { kind: "unreadable"; reason: string };

export async function loadPipelineAt(
  deps: ApiDeps,
  key: string,
  commitId: string,
): Promise<PipelineAtCommit> {
  let source: string | undefined;
  try {
    source = await fileAtCommit(deps, key, commitId, PIPELINE_PATH);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log.warn("could not read the pipeline", { repo: key, sha: commitId, reason });
    return { kind: "unreadable", reason };
  }
  if (source === undefined) return { kind: "missing" };

  const parsed = parsePipeline(source);
  return parsed.ok
    ? { kind: "parsed", pipeline: parsed.pipeline }
    : { kind: "invalid", errors: parsed.errors };
}
