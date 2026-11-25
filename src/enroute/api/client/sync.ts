import { expectWire, Reader, Writer } from "../../hooks/wire";
import { decodeObjectId, encodeRepoKey } from "../common";

/**
 * `SyncService` (D44, 0048): the types a mirror's fetch and push share, and their wire
 * codecs. Kept apart from `createEnrouteClient` because a caller that never mirrors only
 * needs the shapes.
 */

/** `RefFetchOutcome.Status` in `sync.proto`. */
export type RefFetchStatus =
  "STATUS_UNSPECIFIED" | "STATUS_UPDATED" | "STATUS_DELETED" | "STATUS_REJECTED";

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

/** `RefPushOutcome.Status` in `sync.proto`. */
export type RefPushStatus =
  | "STATUS_UNSPECIFIED"
  | "STATUS_UPDATED"
  | "STATUS_DELETED"
  | "STATUS_UP_TO_DATE"
  | "STATUS_REJECTED";

const PUSH_STATUSES: Record<number, RefPushStatus> = {
  0: "STATUS_UNSPECIFIED",
  1: "STATUS_UPDATED",
  2: "STATUS_DELETED",
  3: "STATUS_UP_TO_DATE",
  4: "STATUS_REJECTED",
};

/**
 * One ref a push mirror sends. Mirrors never delete: an empty `source` in the contract
 * means "remove `destination`", and erasing somebody else's ref is not something a mirror
 * configuration should be able to ask for by accident.
 */
export interface PushRefSpec {
  source: string;
  destination?: string;
  /** Send even when the remote is not an ancestor. Refused unless explicitly configured. */
  force?: boolean;
}

export interface PushToRemoteInput {
  key: string;
  upstream: string;
  credentials?: { username: string; password: string } | { token: string };
  /** Explicit; the contract refuses an empty list and so do we. */
  refs: PushRefSpec[];
  /** All refs land or none, using the remote's `atomic` capability. */
  atomic?: boolean;
}

export interface RefPushOutcome {
  destination: string;
  oldObjectId?: string;
  newObjectId?: string;
  status: RefPushStatus;
  /** The remote's words for a rejection, or Enroute's when it refused a force-less rewind. */
  message?: string;
}

function encodeRemote(upstream: string, credentials: PushToRemoteInput["credentials"]): Writer {
  const remote = new Writer().string(1, upstream);
  if (credentials) {
    if ("token" in credentials) {
      remote.string(3, credentials.token);
    } else {
      remote.message(
        2,
        new Writer().string(1, credentials.username).string(2, credentials.password),
      );
    }
  }
  return remote;
}

/**
 * `PushToRemoteRequest` = repo 1, remote 2, refs 3, atomic 4
 * `RefSpec` = source 1, destination 2, force 3
 */
export function encodePushToRemoteRequest(input: PushToRemoteInput): Uint8Array {
  const writer = new Writer()
    .message(1, encodeRepoKey(input.key))
    .message(2, encodeRemote(input.upstream, input.credentials));

  for (const ref of input.refs) {
    const spec = new Writer().string(1, ref.source);
    if (ref.destination !== undefined) spec.string(2, ref.destination);
    if (ref.force) spec.bool(3, true);
    writer.message(3, spec);
  }
  writer.bool(4, input.atomic === true);
  return writer.finish();
}

export function decodePushToRemoteResponse(bytes: Uint8Array): RefPushOutcome[] {
  const reader = new Reader(bytes);
  const outcomes: RefPushOutcome[] = [];

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 2, "PushToRemoteResponse.outcomes");
      outcomes.push(decodeRefPushOutcome(reader.bytes()));
    } else {
      reader.skip(wire);
    }
  }

  return outcomes;
}

function decodeRefPushOutcome(bytes: Uint8Array): RefPushOutcome {
  const reader = new Reader(bytes);
  let destination = "";
  let oldObjectId: string | undefined;
  let newObjectId: string | undefined;
  let status: RefPushStatus = "STATUS_UNSPECIFIED";
  let message: string | undefined;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "RefPushOutcome.destination");
        destination = reader.string();
        break;
      case 2:
        expectWire(wire, 2, "RefPushOutcome.old_object_id");
        oldObjectId = decodeObjectId(reader.bytes());
        break;
      case 3:
        expectWire(wire, 2, "RefPushOutcome.new_object_id");
        newObjectId = decodeObjectId(reader.bytes());
        break;
      case 4:
        expectWire(wire, 0, "RefPushOutcome.status");
        status = PUSH_STATUSES[reader.varint()] ?? "STATUS_UNSPECIFIED";
        break;
      case 5:
        expectWire(wire, 2, "RefPushOutcome.message");
        message = reader.string();
        break;
      default:
        reader.skip(wire);
    }
  }

  return {
    destination,
    status,
    ...(oldObjectId !== undefined ? { oldObjectId } : {}),
    ...(newObjectId !== undefined ? { newObjectId } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/**
 * `FetchFromRemoteRequest` = repo 1, remote 2, prefixes 3
 * `Remote` = url 1, basic 2 (username 1, password 2), bearer_token 3
 */
export function encodeFetchFromRemoteRequest(input: FetchFromRemoteInput): Uint8Array {
  const remote = encodeRemote(input.upstream, input.credentials);
  const writer = new Writer().message(1, encodeRepoKey(input.key)).message(2, remote);
  for (const prefix of input.prefixes) writer.string(3, prefix);
  return writer.finish();
}

export function decodeFetchFromRemoteResponse(bytes: Uint8Array): RefFetchOutcome[] {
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
