import { createGrpcChannel, type GrpcCallOptions } from "../../grpc/client";
import { EnrouteError } from "../../grpc/status";
import { decodeCreateCommitResponse, encodeCreateCommitRequest } from "../commits";
import {
  decodeDiffCommitResponse,
  decodeFindMergeBasesResponse,
  decodeGetObjectResponse,
  decodeListCommitsResponse,
  decodeListTreeResponse,
  encodeDiffCommitRequest,
  encodeFindMergeBasesRequest,
  encodeGetObjectRequest,
  encodeListCommitsRequest,
  encodeListTreeRequest,
  type EnrouteCommit,
  type FileChange,
  type ObjectHeader,
  type TreeEntry,
} from "../objects";
import {
  decodeCreateRepositoryResponse,
  decodeGetRepositoryResponse,
  decodeListRepositoriesResponse,
  encodeCreateRepositoryRequest,
  encodeListRepositoriesRequest,
  encodeRepoRequest,
  type EnrouteRepository,
} from "../repository";
import {
  decodeIsAncestorResponse,
  decodeListRefsResponse,
  decodeUpdateRefsResponse,
  encodeIsAncestorRequest,
  encodeListRefsRequest,
  encodeUpdateRefsRequest,
} from "../refs";
import {
  decodeFetchFromRemoteResponse,
  decodePushToRemoteResponse,
  encodeFetchFromRemoteRequest,
  encodePushToRemoteRequest,
} from "./sync";
import { ObjectTooLargeError, type EnrouteClient } from "./types";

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

    async pushToRemote(input) {
      // A first push sends as much history as a first fetch receives, so it gets the same
      // long deadline. Only the 30s default would fail it at the client while Enroute,
      // which is the one speaking git, was still working.
      const answer = await channel.unary(
        `${PREFIX}.SyncService/PushToRemote`,
        encodePushToRemoteRequest(input),
        { ...call, timeoutMs: 30 * 60_000 },
      );
      return decodePushToRemoteResponse(answer);
    },

    close() {
      channel.close();
    },
  };
}
