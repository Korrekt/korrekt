/**
 * Fixtures for the relation routes (0110): a second repository, an issue this caller may
 * not read, and the two request shapes every one of those tests writes.
 */

import type { IssueRecord, RepositoryMeta, Visibility } from "../../src/store/types";

import { NOW, fixture, json } from "./fixtures";

export type Built = Awaited<ReturnType<typeof fixture>>;
export type Request = Built["request"];

export const WIDGETS = "/api/v3/repos/acme/widgets";

export const send = (request: Request, path: string, body: unknown, method = "POST") =>
  request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export async function createIssue(
  request: Request,
  repo: string,
  body: Record<string, unknown> = {},
): Promise<{ number: number; repository?: string }> {
  const response = await send(request, `/api/v3/repos/${repo}/issues`, { title: "Work", ...body });
  return await json(response);
}

/**
 * A second repository the caller can address. The fixture's Enroute knows one repository,
 * so a cross-repository test has to teach it another before any route will load it.
 */
export async function secondRepo(built: Built, key: string, visibility: Visibility): Promise<void> {
  const meta: RepositoryMeta = {
    id: key,
    key,
    description: "",
    visibility,
    private: visibility !== "public",
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  await built.store.repositories.put(meta, 0);
  await built.deps.enroute.createRepository({ key, defaultBranch: "refs/heads/main" });
}

/** An issue put straight into a repository no route here may write. */
export async function hiddenIssue(built: Built, key: string, number: number): Promise<void> {
  const record: IssueRecord = {
    id: String(number),
    version: 1,
    number,
    title: "A secret",
    body: "",
    state: "open",
    locked: false,
    author: { sub: "user-9", login: "mallory" },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await built.store.repo(key).issues.put(record, 0);
}
