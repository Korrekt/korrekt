/**
 * Mint an access token, for local use.
 *
 *   KORREKT_TOKEN_SECRET=dev bun run token --sub user-1 --groups korrekt:acme:write
 *
 * There is no web UI yet, so this stands in for the "create a token" button.
 * It must be run with the same secret the app was given, or every request it
 * produces will be refused.
 */

import { mintToken } from "../src/enroute/hooks/token";

const args = process.argv.slice(2);

function flag(name: string, fallback?: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
}

const secret = process.env.KORREKT_TOKEN_SECRET;
if (!secret) {
  console.error("KORREKT_TOKEN_SECRET must be set, and must match the app's.");
  process.exit(1);
}

const sub = flag("sub");
if (!sub) {
  console.error("usage: bun run token --sub <id> [--login <name>] [--groups a,b] [--days 30]");
  process.exit(1);
}

const days = Number(flag("days", "30"));
if (!Number.isFinite(days) || days <= 0) {
  console.error("--days must be a positive number");
  process.exit(1);
}

const groups = (flag("groups", "") ?? "")
  .split(",")
  .map((group) => group.trim())
  .filter(Boolean);

const token = mintToken(
  {
    sub,
    login: flag("login", sub) ?? sub,
    ...(flag("name") ? { name: flag("name") } : {}),
    ...(flag("email") ? { email: flag("email") } : {}),
    groups,
    exp: Math.floor(Date.now() / 1000) + Math.round(days * 86_400),
    iat: Math.floor(Date.now() / 1000),
    jti: crypto.randomUUID(),
  },
  secret,
);

console.log(token);
