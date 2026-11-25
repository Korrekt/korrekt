import type { MirrorDeps } from "../mirror";
import type { ApiDeps } from "../helpers";

export function mirrorDepsOf(deps: ApiDeps): MirrorDeps {
  return {
    enroute: deps.enroute,
    store: deps.store,
    now: deps.now,
    ...(deps.webhooks
      ? { openCredential: (ciphertext) => deps.webhooks!.openMirrorCredential(ciphertext) }
      : {}),
  };
}
