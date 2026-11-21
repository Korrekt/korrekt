-- 0005: identity completion (0003). Passkeys, email sign-in codes, several OIDC
-- providers, recovery codes and the identity settings row.
--
-- Passwordless means every credential here is either a public key, a hash or a
-- setting; nothing in these tables can be replayed as a password. Codes are stored
-- as `sha256(id:code)`, so a copied row does not let anyone sign in, and `id` is a
-- per-row salt that makes two identical codes hash differently.
--
-- Passkeys store the credential id, the COSE public key, the signature counter, a
-- person-chosen name and two timestamps. Nothing else: the COSE document already
-- carries its algorithm, transports are a browser hint rather than evidence, and
-- certificates and attestation chains are not kept at all.

CREATE TABLE identity_passkeys (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  name TEXT NOT NULL,
  -- base64url of the COSE_Key bytes. TEXT because rqlite carries parameters as
  -- JSON, and a BLOB would have to be re-encoded anyway.
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX identity_passkeys_by_login ON identity_passkeys (login, created_at);

-- A sign-in or recovery code that was emailed. Rows are never reused: consuming one
-- sets `consumed_at`, and the next request for a code inserts a new row. `attempts`
-- is what makes a guessed code run out.
CREATE TABLE identity_email_codes (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  address TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-in', 'recovery')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX identity_email_codes_by_account ON identity_email_codes (login, purpose, created_at);
CREATE INDEX identity_email_codes_by_address ON identity_email_codes (address, created_at);

-- A WebAuthn challenge, issued once and spent once. `kind` is register or assert;
-- a challenge for one ceremony cannot be presented to the other.
CREATE TABLE identity_challenges (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('register', 'assert')),
  challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX identity_challenges_by_expiry ON identity_challenges (expires_at);

-- One OIDC provider row. `id` is a slug that appears in the sign-in URL; `issuer`
-- is the trust anchor, and the discovery document must declare exactly it. The
-- client secret is stored as-is, like every other credential the store holds (0003).
CREATE TABLE identity_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_secret TEXT,
  groups_claim TEXT NOT NULL DEFAULT 'groups',
  -- JSON object: provider group -> Korrekt group.
  group_mapping TEXT NOT NULL DEFAULT '{}',
  -- keep or drop a claim group the mapping does not name.
  unmapped_groups TEXT NOT NULL DEFAULT 'keep' CHECK (unmapped_groups IN ('keep', 'drop')),
  auto_provision INTEGER NOT NULL DEFAULT 0 CHECK (auto_provision IN (0, 1)),
  -- Adding a provider implies trusting it; this switch can still refuse the link.
  auto_link INTEGER NOT NULL DEFAULT 1 CHECK (auto_link IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  internal_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''
);

-- A provider subject bound to an account. The pair is the key: the same person on
-- two providers is two links to one login, and one provider cannot point at two
-- accounts.
CREATE TABLE identity_links (
  provider_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  login TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (provider_id, subject)
);

CREATE INDEX identity_links_by_login ON identity_links (login);

-- An administrator-minted, single-use recovery code for when email is also lost.
-- `minted_by` is the admin's login, because "who could have done this" is part of
-- the evidence.
CREATE TABLE identity_recovery_codes (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  minted_by TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX identity_recovery_codes_by_login ON identity_recovery_codes (login, created_at);

-- One row for the policy document: passkey verification, session lifetimes, code
-- rate limits and self-registration. A single row means a settings change is one
-- write and readers cannot see half of it.
CREATE TABLE identity_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
