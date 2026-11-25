import { PROPOSAL_QUOTA } from "../../../policy/proposals";
import type { RefCommand } from "../codec";

/** Where proposal branches live (0050). */
export const PROPOSAL_NAMESPACE = "refs/heads/pr/";

/** The prefix one account may push into, and nobody else may. */
export function proposalNamespaceFor(login: string): string {
  return `${PROPOSAL_NAMESPACE}${login}/`;
}

/**
 * The login a contributor grant was issued for, or undefined.
 *
 * Enroute hands `Granted.context` back byte for byte on the hooks of the request it
 * admitted, so this is the one way a `pre_receive` call can learn which account
 * `authorize` let in: the actor in the hook is a subject id, and an id is not a branch
 * name. It is a claim of ours, not of the client — a client cannot set it.
 */
export function encodeProposalGrant(login: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ korrekt: "proposal", v: 1, login }));
}

export function readProposalGrant(context: Uint8Array): string | undefined {
  if (context.length === 0) return undefined;

  try {
    const value = JSON.parse(new TextDecoder().decode(context)) as {
      korrekt?: unknown;
      v?: unknown;
      login?: unknown;
    };
    if (value.korrekt !== "proposal" || value.v !== 1) return undefined;
    if (typeof value.login !== "string" || value.login === "") return undefined;
    return value.login;
  } catch {
    // Not our context. Another grant, or a deployment that puts something else there:
    // either way there is no namespace to allow, and the caller is judged as a plain
    // writer rather than credited with a proposal of unknown ownership.
    return undefined;
  }
}

/**
 * Whether one command of a contributor's push may land.
 *
 * Only the namespace is in question — the push reaches here because `authorize` granted
 * it, and `pre_receive` is where the refname finally exists. Creates also count against
 * the quota (0053): a push that tries to make eleven branches is refused on the eleventh,
 * because a create nobody counted would be storage nobody bounded.
 */
export function judgeProposalPush(
  command: RefCommand,
  login: string,
  quota: { open: number | undefined },
): { judgement: "JUDGEMENT_ALLOW" | "JUDGEMENT_REFUSE"; reason?: string } {
  const namespace = proposalNamespaceFor(login);
  if (!command.refname.startsWith(namespace) || command.refname.length === namespace.length) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: `A proposal is pushed as ${namespace}<name>; ${command.refname} is not yours.`,
    };
  }

  const creating = command.oldObjectId === undefined && command.newObjectId !== undefined;
  if (!creating) return { judgement: "JUDGEMENT_ALLOW" };

  if (quota.open === undefined) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: "The proposal quota cannot be checked, so no branch is created.",
    };
  }

  if (quota.open >= PROPOSAL_QUOTA) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: `You already hold ${PROPOSAL_QUOTA} open proposals in this repository; close one to open another.`,
    };
  }

  quota.open += 1;
  return { judgement: "JUDGEMENT_ALLOW" };
}
