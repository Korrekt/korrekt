/** Row-to-document mapping for the kinds the store indexes (0023, 0071). */

import { join } from "node:path";

import { findReferences } from "../links";
import type { LinkRow, SearchDocument } from "../sql-collection";
import type { IssueRecord, PullRecord, RepositoryMeta } from "../types";

export function repoDir(dataDir: string, key: string): string {
  const segments = key.split("/");

  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\\") ||
        segment.includes("/"),
    )
  ) {
    throw new Error(`repository key is not a safe path: ${JSON.stringify(key)}`);
  }

  return join(dataDir, ...segments);
}

export function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function repositorySearch(record: RepositoryMeta): SearchDocument {
  return {
    title: record.key || record.id,
    body: [record.description, record.homepage ?? "", ...strings(record.topics)]
      .filter((part) => part !== "")
      .join("\n"),
  };
}

export function issueSearch(record: IssueRecord): SearchDocument {
  return { title: record.title, body: record.body };
}

export function pullSearch(record: PullRecord): SearchDocument {
  return { title: record.title, body: record.body };
}

/** The references one record's text made (0071), in the shape the collection records. */
export function referenceRows(body: string, subjectNumber: number): LinkRow[] {
  return findReferences(body).map((reference) => ({
    subjectNumber,
    targetNumber: reference.number,
    ...(reference.scope === undefined ? {} : { targetScope: reference.scope }),
    ...(reference.closes ? { closes: true } : {}),
  }));
}
