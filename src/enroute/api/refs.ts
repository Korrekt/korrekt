import { expectWire, Reader, Writer } from "../hooks/wire";
import {
  decodeObjectId,
  decodeRepoKey,
  decodeTimestamp,
  encodeObjectId,
  encodeRepoKey,
} from "./common";

export interface EnrouteRef {
  name: string;
  objectId: string;
  updatedAt?: number;
}

export interface ListRefsResult {
  refs: EnrouteRef[];
  defaultBranch: string;
}

export interface RefUpdate {
  refname: string;
  /** Unset creates the ref. */
  oldObjectId?: string;
  /** Unset deletes the ref. */
  newObjectId?: string;
}

export type RejectionReason =
  | "REASON_UNSPECIFIED"
  | "REASON_MISSING_OBJECTS"
  | "REASON_FUNNY_REFNAME"
  | "REASON_NON_COMMIT_OBJECT"
  | "REASON_POLICY"
  | "REASON_NON_FAST_FORWARD"
  | "REASON_ALREADY_EXISTS"
  | "REASON_INVALID_REFNAME"
  | "REASON_ATOMIC_FAILURE"
  | "REASON_REPEATED_REF"
  | "REASON_DELETE_CURRENT";

const REASONS: Record<number, RejectionReason> = {
  1: "REASON_MISSING_OBJECTS",
  2: "REASON_FUNNY_REFNAME",
  3: "REASON_NON_COMMIT_OBJECT",
  4: "REASON_POLICY",
  5: "REASON_NON_FAST_FORWARD",
  6: "REASON_ALREADY_EXISTS",
  7: "REASON_INVALID_REFNAME",
  8: "REASON_ATOMIC_FAILURE",
  9: "REASON_REPEATED_REF",
  10: "REASON_DELETE_CURRENT",
};

export interface RefUpdateOutcome {
  refname: string;
  rejection?: { reason: RejectionReason; message: string };
}

export function encodeListRefsRequest(key: string, prefixes: string[] = []): Uint8Array {
  const writer = new Writer().message(1, encodeRepoKey(key));
  for (const prefix of prefixes) writer.string(2, prefix);
  return writer.finish();
}

export function decodeListRefsResponse(bytes: Uint8Array): ListRefsResult {
  const reader = new Reader(bytes);
  const refs: EnrouteRef[] = [];
  let defaultBranch = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "ListRefsResponse.refs");
      refs.push(decodeRef(reader.bytes()));
    } else if (field === 2) {
      expectWire(wire, 2, "ListRefsResponse.default_branch");
      defaultBranch = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return { refs, defaultBranch };
}

function decodeRef(bytes: Uint8Array): EnrouteRef {
  const reader = new Reader(bytes);
  let name = "";
  let objectId = "";
  let updatedAt: number | undefined;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "Ref.name");
        name = reader.string();
        break;
      case 2:
        expectWire(wire, 2, "Ref.object_id");
        objectId = decodeObjectId(reader.bytes()) ?? "";
        break;
      case 3: {
        expectWire(wire, 2, "Ref.updated_at");
        updatedAt = decodeTimestamp(reader.bytes());
        break;
      }
      default:
        reader.skip(wire);
    }
  }

  return { name, objectId, ...(updatedAt !== undefined ? { updatedAt } : {}) };
}

export function encodeUpdateRefsRequest(input: {
  key: string;
  updates: RefUpdate[];
  atomic?: boolean;
}): Uint8Array {
  const writer = new Writer().message(1, encodeRepoKey(input.key));

  for (const update of input.updates) {
    const body = new Writer().string(1, update.refname);
    if (update.oldObjectId !== undefined) {
      body.message(2, encodeObjectId(update.oldObjectId));
    }
    if (update.newObjectId !== undefined) {
      body.message(3, encodeObjectId(update.newObjectId));
    }
    writer.message(2, body);
  }

  writer.bool(3, input.atomic ?? false);
  return writer.finish();
}

export function decodeUpdateRefsResponse(bytes: Uint8Array): RefUpdateOutcome[] {
  const reader = new Reader(bytes);
  const outcomes: RefUpdateOutcome[] = [];

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 2, "UpdateRefsResponse.outcomes");
      outcomes.push(decodeOutcome(reader.bytes()));
    } else {
      reader.skip(wire);
    }
  }

  return outcomes;
}

function decodeOutcome(bytes: Uint8Array): RefUpdateOutcome {
  const reader = new Reader(bytes);
  let refname = "";
  let rejection: RefUpdateOutcome["rejection"];

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "RefUpdateOutcome.refname");
      refname = reader.string();
    } else if (field === 2) {
      expectWire(wire, 2, "RefUpdateOutcome.rejection");
      rejection = decodeRejection(reader.bytes());
    } else {
      reader.skip(wire);
    }
  }

  return { refname, ...(rejection ? { rejection } : {}) };
}

function decodeRejection(bytes: Uint8Array): NonNullable<RefUpdateOutcome["rejection"]> {
  const reader = new Reader(bytes);
  let reason: RejectionReason = "REASON_UNSPECIFIED";
  let message = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 0, "Rejection.reason");
      reason = REASONS[reader.varint()] ?? "REASON_UNSPECIFIED";
    } else if (field === 2) {
      expectWire(wire, 2, "Rejection.message");
      message = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return { reason, message };
}

export function encodeIsAncestorRequest(input: {
  key: string;
  ancestor: string;
  descendant: string;
}): Uint8Array {
  return new Writer()
    .message(1, encodeRepoKey(input.key))
    .message(2, encodeObjectId(input.ancestor))
    .message(3, encodeObjectId(input.descendant))
    .finish();
}

export function decodeIsAncestorResponse(bytes: Uint8Array): boolean {
  const reader = new Reader(bytes);

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 0, "IsAncestorResponse.is_ancestor");
      return reader.bool();
    }
    reader.skip(wire);
  }

  return false;
}
