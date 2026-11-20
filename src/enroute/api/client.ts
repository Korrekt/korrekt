import { createGrpcChannel, type GrpcCallOptions } from "../grpc/client";
import { EnrouteError } from "../grpc/status";
import { expectWire, Reader, Writer } from "../hooks/wire";
import { decodeObjectId, encodeRepoKey } from "./common";
import { decodeCreateCommitResponse, encodeCreateCommitRequest, type CreateCommitInput, type CreateCommitResult } from "./commits";
import {
  decodeGetObjectResponse,
  decodeListCommitsResponse,
  decodeListTreeResponse,
  decodeDiffCommitResponse,
  decodeFindMergeBasesResponse,
  encodeDiffCommitRequest,
  encodeFindMergeBasesRequest,
  encodeGetObjectRequest,
  encodeListCommitsRequest,
  encodeListTreeRequest,
  type FileChange,
  type ListTreeResult,
  type ObjectHeader,
  type TreeEntry,
  type EnrouteCommit,
} from "./objects";
import {
  decodeCreateRepositoryResponse,
  decodeGetRepositoryResponse,
  decodeListRepositoriesResponse,
  encodeCreateRepositoryRequest,
  encodeListRepositoriesRequest,
  encodeRepoRequest,
  type EnrouteRepository,
  type ListRepositoriesPage,
  type ObjectFormat,
} from "./repository";
import {
  decodeIsAncestorResponse,
  decodeListRefsResponse,
  decodeUpdateRefsResponse,
  encodeIsAncestorRequest,
  encodeListRefsRequest,
  encodeUpdateRefsRequest,
  type ListRefsResult,
  type RefUpdate,
  type RefUpdateOutcome,
} from "./refs";

export interface GetObjectResult {
  header: ObjectHeader;
  data: Uint8Array;
}

/** `RefFetchOutcome.Status` in `sync.proto`. */
export type RefFetchStatus =
  | "STATUS_UNSPECIFIED"
  | "STATUS_UPDATED"
  | "STATUS_DELETED"
  | "STATUS_REJECTED";

const FETCH_STATUSES: Record<number, RefFetchStatus> = {
  0: "STATUS_UNSPECIFIED",
  1: "STATUS_UPDATED",
  2: "STATUS_DELETED",
  3: "STATUS_REJECTED",
};

/**
 * What one ref did, or why it did nothing. A rejected ref is an outcome of a successful
 * call, not a failure of it: the other refs still land (D44).
 */
export interface RefFetchOutcome {
  ref: string;
  oldObjectId?: string;
  newObjectId?: string;
  status: RefFetchStatus;
  /** The refusing check's own words, for `STATUS_REJECTED`. */
  message?: string;
}

export interface FetchFromRemoteInput {
  key: string;
  /** Smart HTTP URL of the upstream, e.g. `https://github.com/acme/widgets.git`. */
  upstream: string;
  /** Omitted for an anonymous fetch; a public upstream needs none. */
  credentials?: { username: string; password: string } | { token: string };
  /** `refs/heads/` and friends. Enroute refuses an empty list, so this must not be empty. */
  prefixes: string[];
}

/**
 * `FetchFromRemoteRequest` = repo 1, remote 2, prefixes 3
 * `Remote` = url 1, basic 2 (username 1, password 2), bearer_token 3
 */
function encodeFetchFromRemoteRequest(input: FetchFromRemoteInput): Uint8Array {
  const remote = new Writer().string(1, input.upstream);

  if (input.credentials) {
    if ("token" in input.credentials) {
      remote.string(3, input.credentials.token);
    } else {
      remote.message(
        2,
        new Writer()
          .string(1, input.credentials.username)
          .string(2, input.credentials.password),
      );
    }
  }

  const writer = new Writer().message(1, encodeRepoKey(input.key)).message(2, remote);
  for (const prefix of input.prefixes) writer.string(3, prefix);
  return writer.finish();
}

function decodeFetchFromRemoteResponse(bytes: Uint8Array): RefFetchOutcome[] {
  const reader = new Reader(bytes);
  const outcomes: RefFetchOutcome[] = [];

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 2, "FetchFromRemoteResponse.outcomes");
      outcomes.push(decodeRefFetchOutcome(reader.bytes()));
    } else {
      reader.skip(wire);
    }
  }

  return outcomes;
}

function decodeRefFetchOutcome(bytes: Uint8Array): RefFetchOutcome {
  const reader = new Reader(bytes);
  let ref = "";
  let oldObjectId: string | undefined;
  let newObjectId: string | undefined;
  let status: RefFetchStatus = "STATUS_UNSPECIFIED";
  let message: string | undefined;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "RefFetchOutcome.name");
        ref = reader.string();
        break;
      case 2:
        expectWire(wire, 2, "RefFetchOutcome.old_object_id");
        oldObjectId = decodeObjectId(reader.bytes());
        break;
      case 3:
        expectWire(wire, 2, "RefFetchOutcome.new_object_id");
        newObjectId = decodeObjectId(reader.bytes());
        break;
      case 4:
        expectWire(wire, 0, "RefFetchOutcome.status");
        status = FETCH_STATUSES[reader.varint()] ?? "STATUS_UNSPECIFIED";
        break;
      case 5:
        expectWire(wire, 2, "RefFetchOutcome.message");
        message = reader.string();
        break;
      default:
        reader.skip(wire);
    }
  }

  return {
    ref,
    status,
    ...(oldObjectId !== undefined ? { oldObjectId } : {}),
    ...(newObjectId !== undefined ? { newObjectId } : {}),
    ...(message !== undefined ? { message } : {}),
  };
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
  updateRefs(
    key: string,
    updates: RefUpdate[],
    atomic?: boolean,
  ): Promise<RefUpdateOutcome[]>;
  isAncestor(key: string, ancestor: string, descendant: string): Promise<boolean>;

  getObject(
    key: string,
    objectId: string,
    options?: { maxBytes?: number; signal?: AbortSignal },
  ): Promise<GetObjectResult>;
  listTree(key: string, objectId: string): Promise<ListTreeResult>;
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
   * deployment's client always does, and `src/api/v3/mirror.ts` treats an absent
   * implementation as a recorded failure rather than pretending a fetch happened.
   */
  fetchFromRemote?(input: FetchFromRemoteInput): Promise<RefFetchOutcome[]>;

  close(): void;
}

const PREFIX = "/enroute.api.v1alpha1";

export function createEnrouteClient(options: {
  address: string;
  timeoutMs?: number;
}): EnrouteClient {
  const channel = createGrpcChannel(options.address);
  const call: GrpcCallOptions = { timeoutMs: options.timeoutMs };

  /** Reads may be retried once: a lost connection did not change the answer. */
  async function read<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof EnrouteError && error.retryable) return await fn();
      throw error;
    }
  }

  return {
    async createRepository(input) {
      const answer = await channel.unary(
        `${PREFIX}.RepositoryService/CreateRepository`,
        encodeCreateRepositoryRequest(input),
        call,
      );
      return decodeCreateRepositoryResponse(answer);
    },

    getRepository(key) {
      return read(async () => {
        const answer = await channel.unary(
          `${PREFIX}.RepositoryService/GetRepository`,
          encodeRepoRequest(key),
          call,
        );
        return decodeGetRepositoryResponse(answer);
      });
    },

    listRepositories(input = {}) {
      return read(async () => {
        const answer = await channel.unary(
          `${PREFIX}.RepositoryService/ListRepositories`,
          encodeListRepositoriesRequest(input),
          call,
        );
        return decodeListRepositoriesResponse(answer);
      });
    },

    async listAllRepositories(prefix = "") {
      const repositories: EnrouteRepository[] = [];
      let pageToken = "";

      // The server caps a page; the token is the only terminator.
      for (let page = 0; page < 10_000; page++) {
        const answer = await read(() =>
          channel
            .unary(
              `${PREFIX}.RepositoryService/ListRepositories`,
              encodeListRepositoriesRequest({ prefix, pageToken }),
              call,
            )
            .then(decodeListRepositoriesResponse),
        );

        repositories.push(...answer.repositories);
        if (answer.nextPageToken === "") return repositories;
        pageToken = answer.nextPageToken;
      }

      throw new EnrouteError(13, "ListRepositories did not terminate");
    },

    async deleteRepository(key) {
      await channel.unary(
        `${PREFIX}.RepositoryService/DeleteRepository`,
        encodeRepoRequest(key),
        call,
      );
    },

    listRefs(key, prefixes = []) {
      return read(async () => {
        const answer = await channel.unary(
          `${PREFIX}.RefService/ListRefs`,
          encodeListRefsRequest(key, prefixes),
          call,
        );
        return decodeListRefsResponse(answer);
      });
    },

    async updateRefs(key, updates, atomic = false) {
      const answer = await channel.unary(
        `${PREFIX}.RefService/UpdateRefs`,
        encodeUpdateRefsRequest({ key, updates, atomic }),
        call,
      );
      return decodeUpdateRefsResponse(answer);
    },

    isAncestor(key, ancestor, descendant) {
      return read(async () => {
        const answer = await channel.unary(
          `${PREFIX}.RefService/IsAncestor`,
          encodeIsAncestorRequest({ key, ancestor, descendant }),
          call,
        );
        return decodeIsAncestorResponse(answer);
      });
    },

    async getObject(key, objectId, options = {}) {
      const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
      let header: ObjectHeader | undefined;
      const chunks: Uint8Array[] = [];
      let total = 0;

      await channel.stream(
        `${PREFIX}.ObjectService/GetObject`,
        encodeGetObjectRequest(key, objectId),
        (message) => {
          const decoded = decodeGetObjectResponse(message);

          if (decoded.header) {
            header = decoded.header;
            if (header.size > maxBytes) throw new ObjectTooLargeError(header.size);
            return;
          }

          if (decoded.data) {
            total += decoded.data.length;
            if (total > maxBytes) throw new ObjectTooLargeError(total);
            chunks.push(decoded.data);
          }
        },
        { ...call, signal: options.signal },
      );

      if (!header) throw new EnrouteError(13, "GetObject sent no header");

      const data = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
      }

      return { header, data };
    },

    async listTree(key, objectId) {
      const entries: TreeEntry[] = [];
      let truncated = false;

      await channel.stream(
        `${PREFIX}.ObjectService/ListTree`,
        encodeListTreeRequest(key, objectId),
        (message) => {
          const page = decodeListTreeResponse(message);
          entries.push(...page.entries);
          truncated ||= page.truncated;
        },
        call,
      );

      return { entries, truncated };
    },

    async listCommits(key, commitId, options = {}) {
      const commits: EnrouteCommit[] = [];
      let nextPageToken = "";

      await channel.stream(
        `${PREFIX}.ObjectService/ListCommits`,
        encodeListCommitsRequest({ key, commitId, ...options }),
        (message) => {
          const page = decodeListCommitsResponse(message);
          commits.push(...page.commits);
          if (page.nextPageToken) nextPageToken = page.nextPageToken;
        },
        call,
      );

      return { commits, nextPageToken };
    },

    async diffCommit(key, commitId, baseCommitId) {
      const changes: FileChange[] = [];
      let truncated = false;

      await channel.stream(
        `${PREFIX}.ObjectService/DiffCommit`,
        encodeDiffCommitRequest({ key, commitId, baseCommitId }),
        (message) => {
          const page = decodeDiffCommitResponse(message);
          changes.push(...page.changes);
          truncated ||= page.truncated;
        },
        call,
      );

      return { changes, truncated };
    },

    findMergeBases(key, commitA, commitB) {
      return read(async () => {
        const answer = await channel.unary(
          `${PREFIX}.ObjectService/FindMergeBases`,
          encodeFindMergeBasesRequest({ key, commitA, commitB }),
          call,
        );
        return decodeFindMergeBasesResponse(answer);
      });
    },

    async createCommit(input) {
      const answer = await channel.unary(
        `${PREFIX}.CommitService/CreateCommit`,
        encodeCreateCommitRequest(input),
        { ...call, timeoutMs: options.timeoutMs ?? 30_000 },
      );
      return decodeCreateCommitResponse(answer);
    },

    async fetchFromRemote(input) {
      // Enroute allows an hour for a fetch and a minute of silence. A deadline much shorter
      // would fail a large first mirror at the client instead of letting the server finish;
      // this is the call that is allowed to be slow.
      const answer = await channel.unary(
        `${PREFIX}.SyncService/FetchFromRemote`,
        encodeFetchFromRemoteRequest(input),
        { ...call, timeoutMs: 30 * 60_000 },
      );
      return decodeFetchFromRemoteResponse(answer);
    },

    close() {
      channel.close();
    },
  };
}
