import { type GraphQLSchema } from "graphql";

import { nodeId } from "../../v3/helpers";
import { verifyCommit } from "../../v3/signing-keys";
import { rollupFor } from "./checks";
import { field, type GraphQLContext } from "./core";
import { type PullObject } from "./objects/pull";

export function registerChecks(schema: GraphQLSchema): void {
  /**
   * A commit's signature (0086). The verdict is read the same way REST reads it — the
   * object, then the registered keys — so the badge and the API cannot disagree.
   */
  field(schema, "Commit", "signature").resolve = async (source, _args, context) => {
    const commit = source as { oid?: string; key?: string; repository?: { key?: string } };
    const key = commit.key ?? commit.repository?.key ?? "";
    const oid = commit.oid ?? "";
    if (!key || !oid) return null;
    const ctx = context as GraphQLContext;
    let verdict: Awaited<ReturnType<typeof verifyCommit>>;
    try {
      verdict = await verifyCommit(ctx.deps, key, oid);
    } catch {
      return null;
    }
    if (!verdict.signature) return null;
    return {
      __typename: "GitSignature",
      isValid: verdict.verified,
      wasSignedByGitHub: false,
      state: verdict.verified ? "valid" : (verdict.reason ?? "invalid"),
      email: "",
      payload: verdict.payload ?? "",
      signature: verdict.signature,
      // The signer is the account the key belongs to. No email: the commit's own author
      // address is not what made the signature valid, the key is.
      signer: verdict.login
        ? {
            __typename: "User",
            id: nodeId("User", verdict.login),
            login: verdict.login,
            name: verdict.login,
          }
        : null,
    };
  };

  field(schema, "Commit", "statusCheckRollup").resolve = (source, _args, context) => {
    const commit = source as {
      id?: string;
      oid?: string;
      sha?: string;
      key?: string;
      repository?: { key?: string; nameWithOwner?: string };
    };
    // `gh pr checks` reaches the commit through `pullRequest.commits`, whose node carries
    // `oid` and a `repository` object rather than `id` and `key`. `id` is a node id, not a
    // commit id, so preferring it looked for checks under an opaque string and answered an
    // empty rollup for every pull — the failure `gh pr checks` printed as "no checks".
    const key = commit.key ?? commit.repository?.key ?? commit.repository?.nameWithOwner ?? "";
    const sha = commit.oid ?? commit.sha ?? commit.id ?? "";
    if (!key || !sha) {
      return {
        contexts: {
          nodes: [],
          totalCount: 0,
          pageInfo: {
            hasNextPage: false,
            hasPreviousPage: false,
            endCursor: null,
            startCursor: null,
          },
        },
      };
    }
    return rollupFor(context as GraphQLContext, key, sha);
  };

  field(schema, "PullRequest", "statusCheckRollup").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return rollupFor(context as GraphQLContext, pull.key, pull.headSha);
  };

  field(schema, "CheckRun", "isRequired").resolve = (source) =>
    Boolean((source as { required?: boolean }).required);
  field(schema, "StatusContext", "isRequired").resolve = (source) =>
    Boolean((source as { required?: boolean }).required);

  field(schema, "StatusContext", "isRequired").resolve = () => false;
  field(schema, "CheckRun", "isRequired").resolve = () => false;
}
