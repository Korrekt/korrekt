/** The parts every record shares: who acted, and what version a row is at. */

export interface Actor {
  /** Stable IdP subject. Never an email, never a token. */
  sub: string;
  login: string;
  name?: string;
  email?: string;
}

export interface Versioned {
  id: string;
  version: number;
}
