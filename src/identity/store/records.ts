/**
 * The identity tables' shapes (0003, schema 0005).
 *
 * The rest of the store speaks `Collection<T>` over the generic `records` table.
 * These rows are deliberately not records: a sign-in code is consumed by a
 * conditional UPDATE, and a passkey is looked up by credential id from an
 * unauthenticated request. Both want an index and an atomic statement, not a
 * read-then-write of a JSON document.
 */

export interface PasskeyRecord {
  /** base64url credential id. */
  id: string;
  login: string;
  name: string;
  /** base64url COSE_Key bytes; the algorithm is inside the document. */
  publicKey: string;
  counter: number;
  createdAt: number;
  lastUsedAt?: number;
}

export interface ChallengeRecord {
  id: string;
  login: string;
  kind: "register" | "assert";
  challenge: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number;
}

export interface ProviderRecord {
  /** The slug in the sign-in URL. */
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  groupsClaim: string;
  /** provider group -> Korrekt group. */
  groupMapping: Record<string, string>;
  unmappedGroups: "keep" | "drop";
  autoProvision: boolean;
  autoLink: boolean;
  enabled: boolean;
  internalUrl?: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
}

export interface IdentityLink {
  providerId: string;
  subject: string;
  login: string;
  email: string;
  linkedAt: number;
}

export interface RecoveryCodeRecord {
  id: string;
  login: string;
  codeHash: string;
  mintedBy: string;
  reason?: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number;
}

export interface IdentityStore {
  listPasskeys(login: string): Promise<PasskeyRecord[]>;
  getPasskey(id: string): Promise<PasskeyRecord | undefined>;
  putPasskey(record: PasskeyRecord): Promise<void>;
  /** Update the counter and last-use stamp after a successful assertion. */
  touchPasskey(id: string, at: number, counter: number): Promise<void>;
  deletePasskey(id: string, login: string): Promise<boolean>;

  putChallenge(record: ChallengeRecord): Promise<void>;
  /** Single use: returns the row only to the caller that consumed it. */
  consumeChallenge(id: string, at: number): Promise<ChallengeRecord | undefined>;

  listProviders(): Promise<ProviderRecord[]>;
  getProvider(id: string): Promise<ProviderRecord | undefined>;
  putProvider(record: ProviderRecord): Promise<void>;
  deleteProvider(id: string): Promise<boolean>;

  getLink(providerId: string, subject: string): Promise<IdentityLink | undefined>;
  putLink(link: IdentityLink): Promise<void>;

  putRecoveryCode(record: RecoveryCodeRecord): Promise<void>;
  latestRecoveryCode(login: string): Promise<RecoveryCodeRecord | undefined>;
  consumeRecoveryCode(id: string, at: number): Promise<boolean>;

  getSetting(key: string): Promise<string | undefined>;
  setSetting(key: string, value: string, at: number): Promise<void>;
}
