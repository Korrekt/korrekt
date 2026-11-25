/**
 * The first hook with a real answer: which repository is this, and may this caller touch
 * it? (D31, D36, D43, 0046, 0049–0055, 0067, 0069.)
 *
 * Every path out of here is either an explicit grant or an explicit refusal. There is no
 * "allow because unsure" — Enroute fails the Git request closed, and that is the behaviour
 * we want when our own inputs are missing.
 */

export { decideAuthorize } from "./decide";
export {
  PROPOSAL_NAMESPACE,
  encodeProposalGrant,
  judgeProposalPush,
  proposalNamespaceFor,
  readProposalGrant,
} from "./proposal";
export type { AuthorizeDeps } from "./types";
