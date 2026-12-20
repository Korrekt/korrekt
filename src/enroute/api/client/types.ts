import type { CreateCommitInput, CreateCommitResult } from "../commits";
import type {
  EnrouteCommit,
  FileChange,
  ListTreeResult,
  ObjectHeader,
  TreeEntry,
} from "../objects";
import type { ListRefsResult, RefUpdate, RefUpdateOutcome } from "../refs";
import type { EnrouteRepository, ListRepositoriesPage, ObjectFormat } from "../repository";
import type {
  FetchFromRemoteInput,
  PushToRemoteInput,
  RefFetchOutcome,
  RefPushOutcome,
} from "./sync";

export interface GetObjectResult {
  header: ObjectHeader;
  data: Uint8Array;
}

/** The object is larger than the caller agreed to buffer. */
export class ObjectTooLargeError extends Error {
  readonly size: number;

  constructor(size: number) {
    super(`object is ${size} bytes, larger than the caller's limit`);
    this.name = "ObjectTooLargeError";
    this.size = size;
  }
}

export interface EnrouteClient {
  createRepository(input: {
    key: string;
    defaultBranch?: string;
    objectFormat?: ObjectFormat;
  }): Promise<EnrouteRepository>;
  getRepository(key: string): Promise<EnrouteRepository>;
  listRepositories(input?: {
    limit?: number;
    pageToken?: string;
    prefix?: string;
  }): Promise<ListRepositoriesPage>;
  listAllRepositories(prefix?: string): Promise<EnrouteRepository[]>;
  deleteRepository(key: string): Promise<void>;

  listRefs(key: string, prefixes?: string[]): Promise<ListRefsResult>;
  updateRefs(key: string, updates: RefUpdate[], atomic?: boolean): Promise<RefUpdateOutcome[]>;
  isAncestor(key: string, ancestor: string, descendant: string): Promise<boolean>;

  getObject(
    key: string,
    objectId: string,
    options?: { maxBytes?: number; signal?: AbortSignal },
  ): Promise<GetObjectResult>;
  listTree(
    key: string,
    objectId: string,
    options?: { maxEntries?: number },
  ): Promise<ListTreeResult>;
  listCommits(
    key: string,
    commitId: string,
    options?: { limit?: number; pageToken?: string },
  ): Promise<{ commits: EnrouteCommit[]; nextPageToken: string }>;
  diffCommit(
    key: string,
    commitId: string,
    baseCommitId?: string,
  ): Promise<{ changes: FileChange[]; truncated: boolean }>;
  findMergeBases(
    key: string,
    commitA: string,
    commitB: string,
  ): Promise<{ baseCommitIds: string[]; exhausted: boolean }>;

  createCommit(input: CreateCommitInput): Promise<CreateCommitResult>;

  /**
   * `SyncService.FetchFromRemote` (D44): make the refs under `prefixes` match the upstream.
   *
   * Optional because a client fake in a test that never mirrors need not speak it; a
   * deployment's client always does, and `src/api/v3/mirror/` treats an absent
   * implementation as a recorded failure rather than pretending a fetch happened.
   */
  fetchFromRemote?(input: FetchFromRemoteInput): Promise<RefFetchOutcome[]>;

  /**
   * `SyncService.PushToRemote` (0048): send an explicit ref list to somebody else's git
   * server. Optional for the same reason `fetchFromRemote` is: a test client that never
   * mirrors need not speak it, and a mirror run treats an absent implementation as a
   * recorded failure rather than pretending a push happened.
   */
  pushToRemote?(input: PushToRemoteInput): Promise<RefPushOutcome[]>;

  close(): void;
}
