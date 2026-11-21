import type { ProtectionRecord } from "../../store/types";
import { log } from "../../lib/logger";
import { decideAuthorize, type AuthorizeDeps } from "./authorize";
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
      return encodePreReceiveResponse(
        call.commands.map((command) => ({
          refname: command.refname,
          ...judge(rules, command),
        })),
      );
    }

    case "post_receive": {
      log.info("post_receive", {
        repo: call.repoKey,
        actor: call.actor,
        commands: call.commands.map((c) => c.refname),
      });

      if (!deps.policy) return encodePostReceiveResponse([]);

      const branches = deps.policy.defaultBranch
        ? await deps.policy.defaultBranch(call.repoKey)
        : undefined;
      const messages = call.commands
        .filter(
          (command) =>
            command.newObjectId !== undefined &&
            command.refname.startsWith("refs/heads/") &&
            command.refname !== `refs/heads/${branches}`,
        )
        .map((command) => {
          const branch = command.refname.slice("refs/heads/".length);
          return `Open a pull request: ${deps.policy?.publicUrl}/${call.repoKey}/compare/${branch}`;
        });

      return encodePostReceiveResponse(messages);
    }

    case "unknown":
      log.warn("unreadable hook request: no call member was set");
      return new Uint8Array(0);
  }
}
