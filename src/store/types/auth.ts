/** Sign-in state the store keeps: device codes and revoked sessions (D24). */

import type { Versioned } from "./core";

/**
 * One OAuth device-flow login in progress: the short code a person types, and the
 * access token the client collects once they approve it. Short-lived by construction;
 * the record is the only state the flow needs.
 */
export interface DeviceCodeRecord extends Versioned {
  deviceCode: string;
  userCode: string;
  clientId: string;
  scope: string;
  status: "pending" | "approved" | "denied";
  token?: string;
  login?: string;
  expiresAt: number;
  interval: number;
  createdAt: number;
}

export interface RevocationRecord extends Versioned {
  sub: string;
  exp: number;
  revokedAt: number;
  reason?: string;
}
