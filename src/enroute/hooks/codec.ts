import { expectWire, Reader, Writer } from "./wire";

/**
 * Decoding for Enroute's hook contract.
 *
 * The `.proto` files in `proto/` stay the source of truth for field numbers,
 * but nothing parses them at runtime: `wire.ts` reads the proto3 encoding
 * directly. That keeps the runtime dependency count at one (Hono) and
 * introduces no codegen step, per D14/D15.
 *
 * Decoding happens only after the signature has been verified, so the input is
 * from a party we trust. It is still decoded against the schema rather than
 * sniffed, so a contract change surfaces as an error instead of as a silently
 * empty field.
 */

export type AccessName = "ACCESS_UNSPECIFIED" | "ACCESS_READ" | "ACCESS_WRITE";

export interface HookHeader {
  name: string;
  value: string;
}

export interface RefCommand {
  refname: string;
  /** Absent means the command creates the ref. */
  oldObjectId?: string;
  /** Absent means the command deletes the ref. */
  newObjectId?: string;
  /**
   * Whether `oldObjectId` is not an ancestor of `newObjectId`.
   *
   * Only ever true for a command that has both ids, so a **delete arrives with
   * `force: false`**. A rule that refuses force-pushes and nothing else leaves
   * every protected ref deletable. Test for absence before testing `force`.
   */
  force: boolean;
}

export interface AuthorizeCall {
  kind: "authorize";
  repoPath: string;
  access: AccessName;
  headers: HookHeader[];
}

export interface VisibleRefsCall {
  kind: "visible_refs";
  repoKey: string;
  actor: string;
  access: AccessName;
  refnames: string[];
  context: Uint8Array;
}

export interface ReceiveCall {
  kind: "pre_receive" | "post_receive";
  repoKey: string;
  actor: string;
  commands: RefCommand[];
  pushOptions: string[];
  context: Uint8Array;
}

export type HookCall =
  | AuthorizeCall
  | VisibleRefsCall
  | ReceiveCall
  | { kind: "unknown" };

/**
 * Field numbers, from `proto/enroute/hook/v1alpha1/hook.proto`.
 * `HookRequest.call` is a oneof, so exactly one of these is set.
 */
const HOOK_REQUEST = {
  authorize: 1,
  preReceive: 2,
  postReceive: 3,
  visibleRefs: 4,
} as const;

const ACCESS_NAMES: Record<number, AccessName> = {
  1: "ACCESS_READ",
  2: "ACCESS_WRITE",
};

function accessName(value: number): AccessName {
  return ACCESS_NAMES[value] ?? "ACCESS_UNSPECIFIED";
}

function decodeHeader(bytes: Uint8Array): HookHeader {
  const reader = new Reader(bytes);
  let name = "";
  let value = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "Header.name");
      name = reader.string();
    } else if (field === 2) {
      expectWire(wire, 2, "Header.value");
      value = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return { name, value };
}

function decodeObjectId(bytes: Uint8Array): string | undefined {
  const reader = new Reader(bytes);
  let hex: string | undefined;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "ObjectId.hex");
      hex = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return hex;
}

function decodeRepoKey(bytes: Uint8Array): string {
  const reader = new Reader(bytes);
  let key = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "RepoKey.key");
      key = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return key;
}

function decodeRefCommand(bytes: Uint8Array): RefCommand {
  const reader = new Reader(bytes);
  let refname = "";
  let oldObjectId: string | undefined;
  let newObjectId: string | undefined;
  let force = false;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "RefCommand.refname");
        refname = reader.string();
        break;
      case 2:
        expectWire(wire, 2, "RefCommand.old_object_id");
        oldObjectId = decodeObjectId(reader.bytes());
        break;
      case 3:
        expectWire(wire, 2, "RefCommand.new_object_id");
        newObjectId = decodeObjectId(reader.bytes());
        break;
      case 4:
        expectWire(wire, 0, "RefCommand.force");
        force = reader.bool();
        break;
      default:
        reader.skip(wire);
    }
  }

  // Absence is the signal: an unset old_object_id creates the ref, an unset
  // new_object_id deletes it. Do not collapse those into empty strings.
  return {
    refname,
    ...(oldObjectId !== undefined ? { oldObjectId } : {}),
    ...(newObjectId !== undefined ? { newObjectId } : {}),
    force,
  };
}

function decodeReceive(
  kind: "pre_receive" | "post_receive",
  bytes: Uint8Array,
): ReceiveCall {
  const reader = new Reader(bytes);
  const commands: RefCommand[] = [];
  const pushOptions: string[] = [];
  let repoKey = "";
  let actor = "";
  let context: Uint8Array = new Uint8Array(0);

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "repo");
        repoKey = decodeRepoKey(reader.bytes());
        break;
      case 2:
        expectWire(wire, 2, "actor");
        actor = reader.string();
        break;
      case 3:
        expectWire(wire, 2, "commands");
        commands.push(decodeRefCommand(reader.bytes()));
        break;
      case 4:
        expectWire(wire, 2, "context");
        context = reader.bytes();
        break;
      case 5:
        expectWire(wire, 2, "push_options");
        pushOptions.push(reader.string());
        break;
      default:
        reader.skip(wire);
    }
  }

  return { kind, repoKey, actor, commands, pushOptions, context };
}

function decodeAuthorize(bytes: Uint8Array): AuthorizeCall {
  const reader = new Reader(bytes);
  const headers: HookHeader[] = [];
  let repoPath = "";
  let access: AccessName = "ACCESS_UNSPECIFIED";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "AuthorizeRequest.repo_path");
        repoPath = reader.string();
        break;
      case 2:
        expectWire(wire, 2, "AuthorizeRequest.headers");
        headers.push(decodeHeader(reader.bytes()));
        break;
      case 3:
        expectWire(wire, 0, "AuthorizeRequest.access");
        access = accessName(reader.varint());
        break;
      default:
        reader.skip(wire);
    }
  }

  return { kind: "authorize", repoPath, access, headers };
}

function decodeVisibleRefs(bytes: Uint8Array): VisibleRefsCall {
  const reader = new Reader(bytes);
  const refnames: string[] = [];
  let repoKey = "";
  let actor = "";
  let access: AccessName = "ACCESS_UNSPECIFIED";
  let context: Uint8Array = new Uint8Array(0);

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "repo");
        repoKey = decodeRepoKey(reader.bytes());
        break;
      case 2:
        expectWire(wire, 2, "actor");
        actor = reader.string();
        break;
      case 3:
        expectWire(wire, 0, "access");
        access = accessName(reader.varint());
        break;
      case 4:
        expectWire(wire, 2, "refnames");
        refnames.push(reader.string());
        break;
      case 5:
        expectWire(wire, 2, "context");
        context = reader.bytes();
        break;
      default:
        reader.skip(wire);
    }
  }

  return { kind: "visible_refs", repoKey, actor, access, refnames, context };
}

/**
 * Decode a verified `HookRequest` body.
 *
 * The body selects the call, not the URL, which is why there is one route and
 * why this switch is the dispatch.
 */
export function decodeHookRequest(bytes: Uint8Array): HookCall {
  const reader = new Reader(bytes);

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case HOOK_REQUEST.authorize:
        expectWire(wire, 2, "HookRequest.authorize");
        return decodeAuthorize(reader.bytes());
      case HOOK_REQUEST.preReceive:
        expectWire(wire, 2, "HookRequest.pre_receive");
        return decodeReceive("pre_receive", reader.bytes());
      case HOOK_REQUEST.postReceive:
        expectWire(wire, 2, "HookRequest.post_receive");
        return decodeReceive("post_receive", reader.bytes());
      case HOOK_REQUEST.visibleRefs:
        expectWire(wire, 2, "HookRequest.visible_refs");
        return decodeVisibleRefs(reader.bytes());
      default:
        reader.skip(wire);
    }
  }

  return { kind: "unknown" };
}

/**
 * An empty `HookResponse` body, which means "not implemented".
 *
 * A response with no `answer` member set is zero bytes on the wire.
 */
export const EMPTY_HOOK_RESPONSE = new Uint8Array(0);

export type Denial =
  | "DENIAL_UNAUTHORIZED"
  | "DENIAL_FORBIDDEN"
  | "DENIAL_NOT_FOUND";

const DENIAL_CODES: Record<Denial, number> = {
  DENIAL_UNAUTHORIZED: 1,
  DENIAL_FORBIDDEN: 2,
  DENIAL_NOT_FOUND: 3,
};

/**
 * `HookResponse.authorize` = 1
 * `AuthorizeResponse.granted` = 1, `.denied` = 2
 * `Granted.repo` = 1, `.actor` = 2, `.context` = 3
 */
export function encodeAuthorizeGranted(grant: {
  /** The repository key Enroute knows, not the path the client typed. */
  repoKey: string;
  /** The actor, in our namespace. An id, never an email or a credential. */
  actor: string;
  context?: Uint8Array;
}): Uint8Array {
  const repo = new Writer().string(1, grant.repoKey);
  const granted = new Writer().message(1, repo).string(2, grant.actor);

  if (grant.context && grant.context.length > 0) {
    granted.bytes(3, grant.context);
  }

  return new Writer().message(1, new Writer().message(1, granted)).finish();
}

/**
 * `Denied.denial` = 1, `.challenge` = 2
 * `Challenge.www_authenticate` = 1, `.help` = 2
 *
 * A refusal is a field inside a 200 response, never an HTTP status code.
 */
export function encodeAuthorizeDenied(denial: {
  denial: Denial;
  /**
   * Required for DENIAL_UNAUTHORIZED. Git's own credential handling — netrc,
   * credential helpers, a prompted retry — engages only off this header, so a
   * 401 without one is a dead end for the person behind the client.
   */
  wwwAuthenticate?: string;
  /** Printed as `remote:` lines. Include the trailing newline. */
  help?: string;
}): Uint8Array {
  const denied = new Writer().varint(1, DENIAL_CODES[denial.denial]);

  if (denial.wwwAuthenticate !== undefined || denial.help !== undefined) {
    const challenge = new Writer()
      .string(1, denial.wwwAuthenticate ?? "")
      .string(2, denial.help ?? "");
    denied.message(2, challenge);
  }

  return new Writer().message(1, new Writer().message(2, denied)).finish();
}

export type Judgement = "JUDGEMENT_ALLOW" | "JUDGEMENT_REFUSE";

const JUDGEMENT_CODES: Record<Judgement, number> = {
  JUDGEMENT_ALLOW: 1,
  JUDGEMENT_REFUSE: 2,
};

/**
 * `HookResponse.pre_receive` = 2
 * `PreReceiveResponse.judgements` = 1
 * `RefJudgement.refname` = 1, `.judgement` = 2, `.reason` = 3
 *
 * Every command needs a judgement. A command nobody names fails the push,
 * which is the direction to fail in.
 */
export function encodePreReceiveResponse(
  judgements: Array<{ refname: string; judgement: Judgement; reason?: string }>,
): Uint8Array {
  const response = new Writer();

  for (const judgement of judgements) {
    const body = new Writer()
      .string(1, judgement.refname)
      .varint(2, JUDGEMENT_CODES[judgement.judgement]);
    if (judgement.reason) body.string(3, judgement.reason);
    response.message(1, body);
  }

  return new Writer().message(2, response).finish();
}

/** `HookResponse.visible_refs` = 4; `VisibleRefsResponse.refnames` = 1. */
export function encodeVisibleRefsResponse(refnames: string[]): Uint8Array {
  const response = new Writer();
  for (const refname of refnames) response.string(1, refname);
  return new Writer().message(4, response).finish();
}

/** `HookResponse.post_receive` = 3; `PostReceiveResponse.messages` = 1. */
export function encodePostReceiveResponse(messages: string[]): Uint8Array {
  const response = new Writer();
  for (const message of messages) response.string(1, message);
  return new Writer().message(3, response).finish();
}
