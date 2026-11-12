import { decideAuthorize, type AuthorizeDeps } from "./authorize";
import { EMPTY_HOOK_RESPONSE, type HookCall } from "./codec";

export interface DispatchDeps {
  authorize: AuthorizeDeps;
  /** Current time in Unix seconds, injected so tests need no clock control. */
  now: number;
}

/**
 * Answer a hook call.
 *
 * Every branch currently answers nothing, which means "not implemented" and
 * makes Enroute refuse the Git request. That is the correct state until the
 * policy behind each call exists — a default allow here would be a working
 * clone and an unauthenticated forge.
 *
 * Logging lives here rather than in the route so that the decoded call, which
 * is what policy will see, is what gets logged.
 */
export function dispatchHook(call: HookCall, deps: DispatchDeps): Uint8Array {
  switch (call.kind) {
    case "authorize":
      console.info(`[hooks] authorize repo=${call.repoPath} access=${call.access}`);
      return decideAuthorize(call, deps.authorize, deps.now);

    case "visible_refs":
      console.info(
        `[hooks] visible_refs repo=${call.repoKey} actor=${call.actor} ` +
          `access=${call.access} refs=${call.refnames.length}`,
      );
      return EMPTY_HOOK_RESPONSE;

    case "pre_receive":
      console.info(
        `[hooks] pre_receive repo=${call.repoKey} actor=${call.actor} ` +
          `commands=${call.commands.map((c) => c.refname).join(",")}`,
      );
      return EMPTY_HOOK_RESPONSE;

    case "post_receive":
      console.info(
        `[hooks] post_receive repo=${call.repoKey} actor=${call.actor} ` +
          `commands=${call.commands.map((c) => c.refname).join(",")}`,
      );
      return EMPTY_HOOK_RESPONSE;

    case "unknown":
      console.warn("[hooks] unreadable HookRequest: no call member was set");
      return EMPTY_HOOK_RESPONSE;
  }
}
