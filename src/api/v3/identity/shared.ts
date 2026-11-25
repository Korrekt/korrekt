import type { Context } from "hono";

import type { TokenClaims } from "../../../enroute/hooks/token";
import { clientIp } from "../../../lib/audit";
import { log } from "../../../lib/logger";
import { IdentityError } from "../../../identity/service";
import { identityFor } from "../../../identity/registry";
import type { Store, UserRecord } from "../../../store/types";
import type { ApiDeps, ApiEnv } from "../helpers";

export const FAILURES: Record<string, string> = {
  rate_limited: "Too many codes were requested. Try again later.",
  invalid_code: "That code is not valid.",
  expired_code: "That code has expired.",
  too_many_attempts: "That code can no longer be used.",
  passkey_refused: "That passkey could not be verified.",
  challenge: "That attempt expired. Start again.",
  credential_exists: "That passkey is already registered.",
  unknown_account: "Not Found",
  email_required: "An email address is required.",
  email_unverified: "The provider has not verified that email address.",
  link_disabled: "This provider may not link existing accounts.",
  provision_disabled: "No account exists for this identity.",
  unknown_provider: "Not Found",
  provider_disabled: "This provider is disabled.",
  invalid_provider: "The provider settings are not valid.",
  invalid_policy: "The settings are not valid.",
  login_unavailable: "A login could not be allocated.",
  no_subject: "The provider returned no subject.",
};

export function messageFor(error: IdentityError): string {
  return FAILURES[error.code] ?? "The request could not be completed.";
}

export function failure(c: Context<ApiEnv>, error: IdentityError): Response {
  if (error.status >= 500) {
    log.error("identity request failed", { code: error.code, detail: error.detail });
  } else {
    log.warn("identity request refused", {
      code: error.code,
      ...(error.detail ? { detail: error.detail } : {}),
    });
  }
  const headers: Record<string, string> =
    error.code === "rate_limited" ? { "retry-after": "3600" } : {};
  return c.newResponse(JSON.stringify({ message: messageFor(error) }), error.status as never, {
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
}

export async function jsonBody(c: Context<ApiEnv>): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : undefined;
}

export function cookieValue(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

export function safeNext(next: string | undefined): string | undefined {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return undefined;
  return next;
}

/**
 * Claims for a sign-in that did not come from an identity provider. There are no
 * claim groups to trust, so the only groups are the ones this deployment manages
 * itself; team grants are resolved from the login by the access evaluator.
 */
async function localGroups(store: Store, login: string): Promise<string[]> {
  const groups: string[] = [];
  for (const group of await store.groups.list()) {
    if (group.membershipSource !== "korrekt") continue;
    if (group.admins?.includes(login)) groups.push(`korrekt:${group.key}:write`);
    else if (group.members?.includes(login)) groups.push(`korrekt:${group.key}:read`);
  }
  return groups;
}

export async function browserClaims(
  deps: ApiDeps,
  login: string,
  sub: string,
  extra: { name?: string; email?: string; groups?: string[] } = {},
): Promise<TokenClaims> {
  const profile: UserRecord | undefined = await deps.store.users.get(login);
  return {
    sub,
    login,
    ...((extra.name ?? profile?.displayName) ? { name: extra.name ?? profile?.displayName } : {}),
    ...((extra.email ?? profile?.email) ? { email: extra.email ?? profile?.email } : {}),
    groups: extra.groups ?? (await localGroups(deps.store, login)),
    iat: deps.now(),
    exp: deps.now(),
  };
}

/**
 * Issue a session cookie for a ceremony that proved who the person is. The session row
 * is what "signed-in browsers" lists; a failure to write it must not lose the cookie,
 * because the cookie is the session and the row is its shadow.
 */
export async function issueSession(
  c: Context<ApiEnv>,
  deps: ApiDeps,
  claims: TokenClaims,
): Promise<string | undefined> {
  if (!deps.session?.enabled) return undefined;
  const identity = identityFor(deps.store);
  const { idleSeconds } = await identity.sessionLifetime();
  const jti = crypto.randomUUID();
  const token = await deps.session.issue({ ...claims, jti }, deps.now(), idleSeconds);
  if (!token) return undefined;

  try {
    await deps.store.sessions.put(
      {
        id: jti,
        version: 1,
        login: claims.login,
        createdAt: deps.now(),
        lastSeenAt: deps.now(),
        ...(c.req.header("user-agent")
          ? { userAgent: (c.req.header("user-agent") as string).slice(0, 200) }
          : {}),
        ...(clientIp({ get: (name) => c.req.header(name) })
          ? { ip: clientIp({ get: (name) => c.req.header(name) }) as string }
          : {}),
      },
      0,
    );
  } catch (error) {
    log.warn("could not record the identity session", { error });
  }
  return deps.session.cookie(token, idleSeconds);
}
