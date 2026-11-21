/**
 * Where routes find the identity service (0003).
 *
 * `ApiDeps` is a closed shape other tracks also build, so the service is attached to
 * the store instance instead of added to it. Missing attachment is a boot mistake and
 * throws: an identity route that silently invented an in-memory store would accept
 * passkeys and lose them on restart.
 */

import type { Store } from "../store/types";
import type { IdentityService } from "./service";

const attached = new WeakMap<Store, IdentityService>();

export function attachIdentity(store: Store, service: IdentityService): void {
  attached.set(store, service);
}

export function identityFor(store: Store): IdentityService {
  const service = attached.get(store);
  if (!service) {
    throw new Error(
      "identity is not attached to this store: call attachIdentity(store, …) at boot",
    );
  }
  return service;
}
