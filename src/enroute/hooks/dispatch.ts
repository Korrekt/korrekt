import type { ProtectionRecord } from "../../store/types";
import { parseCapabilityActor } from "../../ci/capability";
import { judgeCiPush, type CiPushPolicy } from "../../ci/policy";
import { isProposalRef, type ProposalPolicy } from "../../policy/proposals";
import { log } from "../../lib/logger";
import {
  decideAuthorize,
  judgeProposalPush,
  readProposalGrant,
  type AuthorizeDeps,
} from "./authorize";
import {
  encodePostReceiveResponse,
  encodePreReceiveResponse,
  encodeVisibleRefsResponse,
  type HookCall,
  type RefCommand,
} from "./codec";

export interface PolicyDeps {
  protections: (repoKey: string) => ProtectionRecord[] | Promise<ProtectionRecord[]>;
  /** The branch a first push may create without a pull request. */
  defaultBranch?: (repoKey: string) => string | undefined | Promise<string | undefined>;
  publicUrl: string;
  /**
   * Proposal branches (0049–0057). Absent means the deployment has not wired the proposal
   * lifecycle: a reader's push is still refused a create it cannot be counted against,
   * and nothing opens, updates or closes a pull request.
   */
  proposals?: ProposalPolicy;
  /**
   * The repository's CI push policy (0046). Absent means CI may push nothing: a capability
   * still reaches `pre_receive` — that is the point — and is refused here.
   */
  ciPushPolicy?: (repoKey: string) => CiPushPolicy | undefined | Promise<CiPushPolicy | undefined>;
}

export interface DispatchDeps {
  authorize: AuthorizeDeps;
  /** Current time in Unix seconds, injected so tests need no clock control. */
  now: number;
  policy?: PolicyDeps;
}

function matches(pattern: string, refname: string): boolean {
  return pattern.endsWith("*")
    ? refname.startsWith(pattern.slice(0, -1))
    : pattern === refname;
}

function judge(
  rules: ProtectionRecord[],
  command: RefCommand,
): { judgement: "JUDGEMENT_ALLOW" | "JUDGEMENT_REFUSE"; reason?: string } {
  // 0050: protection rules must never match `pr/*`, however broadly they are written.
  // A proposal branch is already governed by its owner and the repository's maintainers,
  // and a `refs/heads/*` rule that swallowed it would make every proposal unmergeable or
  // undeletable, taking the 1:1 mapping with it (0054, 0056).
  if (isProposalRef(command.refname)) return { judgement: "JUDGEMENT_ALLOW" };

  const rule = rules.find((candidate) => matches(candidate.pattern, command.refname));
  if (!rule) return { judgement: "JUDGEMENT_ALLOW" };

  // Deletion first: a delete carries no newObjectId, so `force` is false for
  // it. A rule that only tested force would leave every protected ref
  // deletable.
  if (command.newObjectId === undefined) {
    return rule.blockDelete
      ? {
          judgement: "JUDGEMENT_REFUSE",
          reason: `${command.refname} is protected and cannot be deleted`,
        }
      : { judgement: "JUDGEMENT_ALLOW" };
  }

  // A create has no old side, and somebody has to be able to make the branch
  // that does not exist yet. There is no history to overwrite.
  if (command.oldObjectId === undefined) return { judgement: "JUDGEMENT_ALLOW" };

  if (command.force && rule.blockForce) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: `${command.refname} is protected: force-pushes are refused`,
    };
  }

  if (!rule.allowDirectPush) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: `${command.refname} is protected: open a pull request`,
    };
  }

  return { judgement: "JUDGEMENT_ALLOW" };
}

/**
 * Answer a hook call.
 *
 * Logging lives here rather than in the route so that the decoded call, which
 * is what policy sees, is what gets logged.
 */
export async function dispatchHook(call: HookCall, deps: DispatchDeps): Promise<Uint8Array> {
  switch (call.kind) {
    case "authorize":
      log.info("authorize", { repo: call.repoPath, access: call.access });
      return await decideAuthorize(call, deps.authorize, deps.now);

    case "visible_refs": {
      log.info("visible_refs", {
        repo: call.repoKey,
        actor: call.actor,
        access: call.access,
        refs: call.refnames.length,
      });
      // Internal refs are hidden, not secret: an object id already known can
      // still be fetched, which is what git's own hideRefs does too.
      return encodeVisibleRefsResponse(
        call.refnames.filter((refname) => !refname.startsWith("refs/korrekt/")),
      );
    }

    case "pre_receive": {
      log.info("pre_receive", {
        repo: call.repoKey,
        actor: call.actor,
        commands: call.commands.map((c) => c.refname),
      });

      if (!deps.policy) {
        // No policy configured is not a licence to allow. An empty answer is
        // "not implemented", which fails the push closed.
        log.warn("pre_receive has no policy; refusing the push", { repo: call.repoKey });
        return new Uint8Array(0);
      }

      const rules = await deps.policy.protections(call.repoKey);

      // A contributor grant carries the login whose `pr/<login>/` namespace this push may
      // touch (0049–0052). Everything else in the push — protection rules, a maintainer's
      // ordinary push — is judged exactly as before.
      const contributor = readProposalGrant(call.context);
      // A CI job's capability never carries a contributor grant: `authorize` produced a
      // writer grant for it. So this branch is only for people, and the capability is
      // judged below by the repository's CI push policy on top of branch protection.
      if (contributor !== undefined) {
        const quota = {
          open: deps.policy.proposals
            ? await deps.policy.proposals.openCount(call.repoKey, contributor)
            : undefined,
        };
        return encodePreReceiveResponse(
          call.commands.map((command) => ({
            refname: command.refname,
            ...judgeProposalPush(command, contributor, quota),
          })),
        );
      }

      const capability = parseCapabilityActor(call.actor);
      const ciPolicy = capability
        ? await deps.policy.ciPushPolicy?.(call.repoKey)
        : undefined;

      return encodePreReceiveResponse(
        call.commands.map((command) => {
          // 0046: a capability is not a policy bypass. Branch protection decides first;
          // the CI policy only narrows what it already allowed.
          const protective = judge(rules, command);
          if (protective.judgement === "JUDGEMENT_REFUSE" || !capability) {
            return { refname: command.refname, ...protective };
          }
          if (capability.repo !== call.repoKey) {
            return {
              refname: command.refname,
              judgement: "JUDGEMENT_REFUSE" as const,
              reason: `${command.refname} may not be pushed by another repository's job`,
            };
          }
          return { refname: command.refname, ...judgeCiPush(ciPolicy, capability, command) };
        }),
      );
    }

    case "post_receive": {
      log.info("post_receive", {
        repo: call.repoKey,
        actor: call.actor,
        commands: call.commands.map((c) => c.refname),
      });

      if (!deps.policy) return encodePostReceiveResponse([]);

      const messages: string[] = [];

      if (deps.policy.proposals) {
        // 0054: the branch and its pull request are created, moved and closed together.
        // The login is known when `authorize` issued a contributor grant; a maintainer's
        // push into the namespace carries the subject alone, and the branch name is the
        // owner either way. Best effort, like `post_receive` itself: a failure here is
        // logged by the policy and the push stands.
        const login = readProposalGrant(call.context);
        messages.push(
          ...(await deps.policy.proposals.afterPush({
            repoKey: call.repoKey,
            actor: { sub: call.actor, ...(login !== undefined ? { login } : {}) },
            commands: call.commands,
            now: deps.now,
          })),
        );
      }

      const branches = deps.policy.defaultBranch
        ? await deps.policy.defaultBranch(call.repoKey)
        : undefined;
      messages.push(
        ...call.commands
          .filter(
            (command) =>
              command.newObjectId !== undefined &&
              command.refname.startsWith("refs/heads/") &&
              // A proposal already has its pull request (0054); pointing at the compare
              // page would ask for a second one.
              !isProposalRef(command.refname) &&
              command.refname !== `refs/heads/${branches}`,
          )
          .map((command) => {
            const branch = command.refname.slice("refs/heads/".length);
            return `Open a pull request: ${deps.policy?.publicUrl}/${call.repoKey}/compare/${branch}`;
          }),
      );

      return encodePostReceiveResponse(messages);
    }

    case "unknown":
      log.warn("unreadable hook request: no call member was set");
      return new Uint8Array(0);
  }
}
