import type { ProviderRecord, RecoveryCodeRecord } from "./records";

export interface PasskeyRow {
  id: string;
  login: string;
  name: string;
  public_key: string;
  counter: number;
  created_at: number;
  last_used_at: number | null;
}

export interface ChallengeRow {
  id: string;
  login: string;
  kind: string;
  challenge: string;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

export interface ProviderRow {
  id: string;
  name: string;
  issuer: string;
  client_id: string;
  client_secret: string | null;
  groups_claim: string;
  group_mapping: string;
  unmapped_groups: string;
  auto_provision: number;
  auto_link: number;
  enabled: number;
  internal_url: string | null;
  created_at: number;
  updated_at: number;
  created_by: string;
}

export interface LinkRow {
  provider_id: string;
  subject: string;
  login: string;
  email: string;
  linked_at: number;
}

export interface RecoveryRow {
  id: string;
  login: string;
  code_hash: string;
  minted_by: string;
  reason: string | null;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

export function provider(row: ProviderRow): ProviderRecord {
  let mapping: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.group_mapping) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      mapping = Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    }
  } catch {
    // A malformed mapping is dropped rather than making every sign-in fail; the
    // provider row is still usable and an admin sees the empty map.
  }
  return {
    id: row.id,
    name: row.name,
    issuer: row.issuer,
    clientId: row.client_id,
    ...(row.client_secret === null ? {} : { clientSecret: row.client_secret }),
    groupsClaim: row.groups_claim,
    groupMapping: mapping,
    unmappedGroups: row.unmapped_groups === "drop" ? "drop" : "keep",
    autoProvision: Number(row.auto_provision) === 1,
    autoLink: Number(row.auto_link) === 1,
    enabled: Number(row.enabled) === 1,
    ...(row.internal_url === null ? {} : { internalUrl: row.internal_url }),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    createdBy: row.created_by,
  };
}

export function recovery(row: RecoveryRow): RecoveryCodeRecord {
  return {
    id: row.id,
    login: row.login,
    codeHash: row.code_hash,
    mintedBy: row.minted_by,
    ...(row.reason === null ? {} : { reason: row.reason }),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    ...(row.consumed_at === null || row.consumed_at === undefined
      ? {}
      : { consumedAt: Number(row.consumed_at) }),
  };
}
