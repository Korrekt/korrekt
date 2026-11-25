/** API budget windows (0069), as a caller sees them. */

/** One API budget window, as a caller sees it in the headers or `/rate_limit` (0069). */
export interface UsageWindow {
  limit: number;
  used: number;
  remaining: number;
  /** Unix seconds at which the window resets. */
  reset: number;
  /** Unix seconds at which the window began; the store's key is (principal, resource). */
  windowStart: number;
  /** False when this request is the one the budget refuses. */
  allowed: boolean;
}

export interface UsageCharge {
  /** The account subject, or `ip:<address>` for an unauthenticated caller. */
  principal: string;
  /** `core`, `search` or `graphql`. */
  resource: string;
  limit: number;
  /** The fixed window's length. Every request maps its own clock to the same boundary. */
  windowSeconds: number;
  now: number;
}

/**
 * API budgets (0069). The counter lives in the store, not in a process, so a request
 * answered by one replica is visibly spent on the next.
 */
export interface ApiUsageStore {
  /**
   * Charges one request. Atomic in one statement: a conditional upsert returns the new
   * count, or no row when this request is already over budget. A denial therefore writes
   * nothing and cannot leave the counter past its limit.
   */
  charge(input: UsageCharge): Promise<UsageWindow>;
  /** Reads a window without spending from it, for `/rate_limit`. */
  peek(input: UsageCharge): Promise<UsageWindow>;
}
