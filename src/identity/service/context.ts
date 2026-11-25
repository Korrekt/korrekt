/**
 * What every part of the identity service shares: the store, the clock, the deployment
 * origin and the two helpers (audit and policy read) that most methods need.
 */

import { recordAudit } from "../../lib/audit";
import { log } from "../../lib/logger";
import type { AuditAction, Store } from "../../store/types";
import type { IdentityStore } from "../store";
import { mergePolicy, type IdentityPolicy } from "./policy";
import type { IdentityServiceOptions } from "./types";

export interface ServiceContext {
  store: Store;
  identity: IdentityStore;
  now: () => number;
  options: IdentityServiceOptions;
  rpId: string;
  origin: string;
  rpName: string;
  audit: (
    action: AuditAction,
    input: {
      actor?: { sub: string; login: string } | null;
      target?: string;
      detail?: Record<string, string | number | boolean>;
    },
  ) => Promise<void>;
  readPolicy: () => Promise<IdentityPolicy>;
}

export function createServiceContext(options: IdentityServiceOptions): ServiceContext {
  const { store, identity, now } = options;
  const rpId = new URL(options.publicUrl).hostname;
  const origin = new URL(options.publicUrl).origin;
  const rpName = options.rpName ?? rpId;

  async function audit(
    action: AuditAction,
    input: {
      actor?: { sub: string; login: string } | null;
      target?: string;
      detail?: Record<string, string | number | boolean>;
    },
  ): Promise<void> {
    await recordAudit(store, {
      at: now(),
      actor: input.actor,
      action,
      ...(input.target ? { target: input.target } : {}),
      ...(input.detail ? { detail: input.detail } : {}),
    });
  }

  async function readPolicy(): Promise<IdentityPolicy> {
    const raw = await identity.getSetting("policy");
    if (!raw) return mergePolicy(undefined);
    try {
      return mergePolicy(JSON.parse(raw) as unknown);
    } catch {
      log.warn("identity policy is not readable; using the defaults");
      return mergePolicy(undefined);
    }
  }

  return { store, identity, now, options, rpId, origin, rpName, audit, readPolicy };
}
