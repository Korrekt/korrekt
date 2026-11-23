/**
 * Mint a personal access token in the registry (0067).
 *
 *   docker compose exec -T app bun scripts/mint-token.ts \
 *     --name laptop --sub user-1 --login dana --groups korrekt:acme:write
 *
 * It writes the same row the Access tokens page writes, so the token appears in the list
 * and can be revoked there. The plaintext is printed once and never stored: the store only
 * ever sees its hash.
 */

import { ACCESS_TOKEN_SCOPES, mintAccessToken } from "../src/auth/access-token";
import { config } from "../src/config";
import { rqliteDriver, waitForStore } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";

const args = process.argv.slice(2);

function flag(name: string, fallback?: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
}

const sub = flag("sub");
if (!sub) {
  console.error(
    "usage: bun run token --sub <id> [--login <name>] [--groups a,b] [--name <label>] [--days 90]",
  );
  process.exit(1);
}

const name = (flag("name") ?? "cli").trim().slice(0, 80);
if (!name) {
  console.error("--name must not be empty");
  process.exit(1);
}

const days = Number(flag("days", "90"));
if (!Number.isFinite(days) || days <= 0 || days > 365) {
  console.error("--days must be between 1 and 365");
  process.exit(1);
}

const groups = (flag("groups", "") ?? "")
  .split(",")
  .map((group) => group.trim())
  .filter(Boolean);

const now = Math.floor(Date.now() / 1000);
const minted = mintAccessToken({
  name,
  sub,
  login: flag("login", sub) ?? sub,
  groups,
  scopes: ACCESS_TOKEN_SCOPES,
  now,
  expiresAt: now + Math.round(days * 86_400),
});

const driver = rqliteDriver({ url: config.storeUrl });
try {
  await waitForStore(driver);
  const store = await createSqlStore({ driver, now: () => now, dataDir: config.dataDir });
  try {
    await store.tokens.create(minted.record, minted.hash);
  } finally {
    await store.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
} finally {
  driver.close();
}

// The only time it is shown. The line on stderr is a comfort, not the credential.
console.log(minted.token);
console.error(`Minted "${name}" for ${minted.record.login}, expiring ${minted.record.expiresAt}.`);
