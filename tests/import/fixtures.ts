import { afterEach } from "bun:test";

import { rmSync } from "node:fs";
import type {
  SourceOrganisation,
  SourceTeam,
  SourceCollaborator,
  SourceHook,
  SourceComment,
  SourceIssue,
  SourceLabel,
  SourceMilestone,
  SourcePull,
  SourceRelease,
  SourceRepository,
  SourceReview,
  SourceReviewComment,
} from "../../src/import/source";

export const NOW = 1_700_000_000;
export const SOURCE = "https://git.example.com/api/v1";
export const SOURCE_REPO = "https://git.example.com/acme/widgets";
export const KEY = "acme/widgets";

export const dirs: string[] = [];
export const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export interface Fixture {
  repository: SourceRepository;
  labels: SourceLabel[];
  milestones: SourceMilestone[];
  issues: SourceIssue[];
  comments: Map<number, SourceComment[]>;
  pulls: SourcePull[];
  reviews: Map<number, SourceReview[]>;
  reviewComments: Map<number, SourceReviewComment[]>;
  releases: SourceRelease[];
  /** The bytes a fake source serves for each asset id. */
  assetBytes: Map<string, Uint8Array>;
  /** Assets the fake source refuses, as a forbidden or missing file would be. */
  assetFailures: Set<string>;
  /** Assets whose bytes are written and then reported as a crash, testing resume. */
  assetCrashes: Set<string>;
  /** Asset ids the fake source was asked to transfer, in order. */
  assetDownloads: string[];
  organisation?: SourceOrganisation;
  teams: SourceTeam[];
  collaborators: SourceCollaborator[];
  hooks: SourceHook[];
}

export function fixture(): Fixture {
  return {
    repository: {
      fullName: KEY,
      owner: "acme",
      name: "widgets",
      description: "Widgets, imported",
      homepage: "https://widgets.example",
      topics: ["Widgets", "Tools"],
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: 900,
      updatedAt: 950,
    },
    labels: [
      { id: "10", name: "bug", color: "#d73a4a", description: "Something is wrong" },
      { id: "11", name: "docs", color: "0075ca", description: "" },
    ],
    milestones: [
      {
        id: "20",
        number: 1,
        title: "v1",
        description: "First release",
        state: "closed",
        dueOn: 1300,
        createdAt: 950,
        updatedAt: 1300,
        creator: { login: "alice" },
      },
    ],
    issues: [
      {
        id: "1001",
        number: 1,
        title: "Closed but not forgotten",
        body: "Imported with its close time.",
        state: "closed",
        createdAt: 1000,
        updatedAt: 1500,
        closedAt: 1400,
        author: { login: "alice" },
        labels: ["bug"],
        milestone: 1,
        assignees: [{ login: "bob" }],
      },
      {
        id: "1002",
        number: 2,
        title: "Written by somebody we cannot map",
        body: "",
        state: "open",
        createdAt: 1100,
        updatedAt: 1100,
        author: { login: "ghost" },
        labels: [],
        assignees: [],
      },
    ],
    comments: new Map([
      [
        1,
        [
          {
            id: "101",
            body: "A real comment",
            createdAt: 1200,
            updatedAt: 1200,
            author: { login: "bob" },
          },
          {
            id: "102",
            body: "A comment from the unmapped account",
            createdAt: 1210,
            author: { login: "ghost" },
          },
        ],
      ],
      [
        3,
        [
          {
            id: "103",
            body: "Conversation on the pull",
            createdAt: 1250,
            updatedAt: 1250,
            author: { login: "bob" },
          },
        ],
      ],
    ]),
    pulls: [
      {
        id: "1003",
        number: 3,
        title: "Merge the widget",
        body: "Imported as merged.",
        state: "closed",
        createdAt: 1200,
        updatedAt: 1600,
        closedAt: 1600,
        author: { login: "bob" },
        labels: ["bug"],
        assignees: [],
        draft: false,
        headRef: "feature/widget",
        headSha: "a".repeat(40),
        baseRef: "main",
        baseSha: "b".repeat(40),
        merged: true,
        mergedAt: 1600,
        mergedBy: { login: "alice" },
        mergeCommit: "c".repeat(40),
        requestedReviewers: [{ login: "alice" }],
      },
    ],
    reviews: new Map([
      [
        3,
        [
          {
            id: "201",
            state: "approved",
            body: "Looks right",
            commitId: "a".repeat(40),
            submittedAt: 1580,
            author: { login: "alice" },
          },
        ],
      ],
    ]),
    reviewComments: new Map([
      [
        3,
        [
          {
            id: "301",
            body: "Could be simpler",
            path: "src/widget.ts",
            line: 12,
            side: "RIGHT",
            createdAt: 1570,
            reviewId: "201",
            author: { login: "alice" },
          },
        ],
      ],
    ]),
    releases: [],
    assetBytes: new Map(),
    assetFailures: new Set(),
    assetCrashes: new Set(),
    assetDownloads: [],
    organisation: undefined,
    teams: [],
    collaborators: [],
    hooks: [],
  };
}

export function releaseFixture(overrides: Partial<SourceRelease> = {}): SourceRelease {
  return {
    id: "9001",
    tagName: "v1.0.0",
    name: "Widgets 1.0",
    body: "First release.",
    targetCommitish: "release/1.0",
    draft: false,
    prerelease: true,
    createdAt: 1700,
    publishedAt: 1710,
    updatedAt: 1710,
    author: { login: "alice" },
    assets: [
      {
        id: "9101",
        name: "widget.bin",
        size: 5,
        contentType: "application/octet-stream",
        downloadUrl: "https://git.example.com/dl/widget.bin",
        createdAt: 1701,
        downloadCount: 7,
      },
      {
        id: "9102",
        name: "notes.txt",
        size: 8,
        contentType: "text/plain",
        downloadUrl: "https://git.example.com/dl/notes.txt",
        createdAt: 1702,
      },
    ],
    ...overrides,
  };
}
