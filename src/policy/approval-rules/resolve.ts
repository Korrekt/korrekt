/**
 * The store a caller's rules live in (0027).
 *
 * An explicit `approvalRules` wins. Otherwise a SQL-backed store (the deployment) gets one
 * over the same rqlite endpoint; a JSONL store (tests) gets none, and the legacy
 * branch-protection evaluator answers there. That keeps every surface on one evaluator per
 * deployment instead of two stores that disagree.
 */

import { config } from "../../config";
import { rqliteDriver } from "../../store/sql";
import { createApprovalRuleStore } from "./store";
import type { ApprovalRuleStore } from "./types";

const derived = new WeakMap<object, ApprovalRuleStore>();
let derivedFromConfig: ApprovalRuleStore | undefined;

export interface ApprovalStoreHost {
  approvalRules?: ApprovalRuleStore;
  store?: unknown;
  now?: () => number;
}

export function approvalStoreFor(deps: ApprovalStoreHost): ApprovalRuleStore | undefined {
  if (deps.approvalRules) return deps.approvalRules;

  const store = deps.store as { leases?: unknown } | undefined;
  if (!store || typeof store !== "object" || !("leases" in store)) return undefined;

  const cached = derived.get(store);
  if (cached) return cached;
  derivedFromConfig ??= createApprovalRuleStore({
    driver: rqliteDriver({ url: config.storeUrl }),
    ...(deps.now ? { now: deps.now } : {}),
  });
  derived.set(store, derivedFromConfig);
  return derivedFromConfig;
}
