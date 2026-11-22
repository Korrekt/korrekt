import type { EnrouteClient } from "../../enroute/api/client";
import type { FileChange } from "../../enroute/api/objects";
import { unifiedDiff, diffStat, type FileDiffInput, type FileStat } from "../../lib/diff";
import type { ApiContext } from "./helpers";

/**
 * Only the object read, so a caller that is not an API route — the proposal policy
 * measuring a head it just wrote — can render a diff without pretending to be one.
 */
export type DiffSource = { enroute: Pick<EnrouteClient, "getObject"> };

const MAX_FILES = 100;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;

function binary(data: Uint8Array): boolean {
  return data.subarray(0, 8000).includes(0);
}

async function readText(
  deps: DiffSource,
  key: string,
  objectId: string | undefined,
  budget: { used: number },
): Promise<{ text?: string; binary?: boolean }> {
  if (!objectId) return {};
  try {
    const object = await deps.enroute.getObject(key, objectId, { maxBytes: MAX_FILE_BYTES });
    budget.used += object.data.length;
    if (object.header.kind !== "blob" || binary(object.data)) return { binary: true };
    return { text: new TextDecoder().decode(object.data) };
  } catch {
    return { binary: true };
  }
}

export interface RenderedDiff {
  files: FileDiffInput[];
  stats: FileStat[];
  truncated: boolean;
}

export async function renderChanges(
  deps: DiffSource,
  key: string,
  changes: FileChange[],
): Promise<RenderedDiff> {
  const budget = { used: 0 };
  const files: FileDiffInput[] = [];
  const stats: FileStat[] = [];
  let truncated = changes.length > MAX_FILES;

  for (const change of changes.slice(0, MAX_FILES)) {
    if (budget.used > MAX_TOTAL_BYTES) {
      truncated = true;
      break;
    }
    const old = await readText(deps, key, change.oldObjectId, budget);
    const next = await readText(deps, key, change.newObjectId, budget);
    const status =
      change.oldObjectId === undefined
        ? "added"
        : change.newObjectId === undefined
          ? "removed"
          : "modified";
    const file: FileDiffInput = {
      path: change.path,
      status,
      ...(old.text !== undefined ? { oldText: old.text } : {}),
      ...(next.text !== undefined ? { newText: next.text } : {}),
      ...(old.binary || next.binary ? { binary: true } : {}),
    };
    files.push(file);
    stats.push(diffStat(file));
  }

  return { files, stats, truncated };
}

export function diffText(files: FileDiffInput[]): string {
  return files.map((file) => unifiedDiff(file)).join("");
}

export function sendDiff(c: ApiContext, text: string): Response {
  return c.newResponse(text, 200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-cache",
  });
}

export function patchText(
  text: string,
  input: { sha: string; author: { name: string; email: string }; date: number; subject: string },
): string {
  const date = new Date(input.date * 1000).toUTCString();
  return [
    `From ${input.sha} Mon Sep 17 00:00:00 2001`,
    `From: ${input.author.name} <${input.author.email}>`,
    `Date: ${date}`,
    `Subject: [PATCH] ${input.subject}`,
    "",
    "---",
    text,
  ].join("\n");
}
