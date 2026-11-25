import { Writer } from "../wire";

/**
 * An empty `HookResponse` body, which means "not implemented".
 *
 * A response with no `answer` member set is zero bytes on the wire.
 */
export const EMPTY_HOOK_RESPONSE = new Uint8Array(0);

export type Denial = "DENIAL_UNAUTHORIZED" | "DENIAL_FORBIDDEN" | "DENIAL_NOT_FOUND";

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
