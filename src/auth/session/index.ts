/**
 * The browser session cookie (D3).
 *
 * A compact JWE with `dir` + `A256GCM`: the payload is encrypted, not merely
 * signed, so a group list cannot be read or edited by the browser. The key is
 * derived from `KORREKT_SESSION_SECRET`; there is no session table.
 *
 * Split into the shapes, the lifetimes and the cookie helpers; this barrel is the
 * module the rest of the application imports.
 */

import type { TokenClaims } from "../../enroute/hooks/token";
import { b64url, cookieValue, COOKIE, PROTECTED, PROTECTED_B64, unb64url } from "./cookies";
import { saneLifetime, TAG_BYTES, type SessionLifetime } from "./lifetime";
import type { SessionClaims, SessionService } from "./types";

export function createSessionService(input: {
  secret: string | undefined;
  publicUrl: string;
  /** Revoked `jti`s, shared with access tokens (D24). */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /**
   * Static lifetime, or a reader that is consulted per request. A function is what an
   * administrator's settings change needs: the next request sees the new window without
   * a restart, and existing cookies keep the `exp` they were issued with.
   */
  lifetime?: SessionLifetime | (() => SessionLifetime | Promise<SessionLifetime>);
}): SessionService {
  const enabled = typeof input.secret === "string" && input.secret !== "";
  const key = enabled
    ? (new Uint8Array(
        new Bun.CryptoHasher("sha256").update(input.secret as string).digest(),
      ) as Uint8Array<ArrayBuffer>)
    : undefined;
  const secure = input.publicUrl.startsWith("https://");

  // The most recently resolved window. `shouldRenew` is synchronous and runs after
  // `verify` in every request path, so it reads the policy `verify` just refreshed.
  let current = saneLifetime(typeof input.lifetime === "function" ? undefined : input.lifetime);

  async function resolveLifetime(): Promise<SessionLifetime> {
    const value = typeof input.lifetime === "function" ? await input.lifetime() : input.lifetime;
    current = saneLifetime(value);
    return current;
  }

  return {
    enabled,

    async issue(claims, now, maxAgeSeconds) {
      if (!key) return undefined;

      const policy = await resolveLifetime();
      const signedInAt = claims.signedInAt ?? now;
      const window = Math.min(
        maxAgeSeconds ?? policy.idleSeconds,
        signedInAt + policy.absoluteSeconds - now,
      );
      if (window <= 0) return undefined;

      const payload: SessionClaims = {
        ...claims,
        signedInAt,
        jti: (claims as { jti?: string }).jti ?? crypto.randomUUID(),
        iat: now,
        exp: now + window,
      };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: PROTECTED },
          await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
          new TextEncoder().encode(JSON.stringify(payload)),
        ),
      );

      const ciphertext = sealed.subarray(0, sealed.length - TAG_BYTES);
      const tag = sealed.subarray(sealed.length - TAG_BYTES);
      return `v1.${PROTECTED_B64}.${b64url(iv)}.${b64url(ciphertext)}.${b64url(tag)}`;
    },

    async verify(token, now) {
      if (!key) return undefined;
      await resolveLifetime();

      const parts = token.split(".");
      if (parts.length !== 5 || parts[0] !== "v1") return undefined;
      if (parts[1] !== PROTECTED_B64) return undefined;

      const iv = unb64url(parts[2] ?? "");
      const ciphertext = unb64url(parts[3] ?? "");
      const tag = unb64url(parts[4] ?? "");
      if (!iv || !ciphertext || !tag) return undefined;

      const sealed = new Uint8Array(ciphertext.length + tag.length);
      sealed.set(ciphertext, 0);
      sealed.set(tag, ciphertext.length);

      let plaintext: ArrayBuffer;
      try {
        plaintext = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: PROTECTED },
          await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]),
          sealed,
        );
      } catch {
        return undefined;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(plaintext));
      } catch {
        return undefined;
      }

      if (!isSession(parsed) || parsed.exp <= now) return undefined;
      if (await input.isRevoked?.(parsed.jti)) return undefined;
      // A cookie issued before renewal existed has no first-sign-in stamp. Its `iat` is the
      // closest truthful value, and its ceiling starts from the same moment.
      return { ...parsed, signedInAt: parsed.signedInAt ?? parsed.iat };
    },

    async fromRequest(headers, now) {
      const token = cookieValue(headers.get("cookie"), COOKIE);
      if (!token) return undefined;
      return this.verify(token, now);
    },

    shouldRenew(claims, now) {
      if (now - claims.iat < current.idleSeconds / 2) return false;
      // Rotate only when the replacement actually buys more time: near the ceiling it would
      // revoke a live `jti` for a cookie that expires at the same moment.
      return (
        Math.min(now + current.idleSeconds, claims.signedInAt + current.absoluteSeconds) >
        claims.exp
      );
    },

    async renew(claims, now) {
      const policy = await resolveLifetime();
      const remaining = claims.signedInAt + policy.absoluteSeconds - now;
      if (remaining <= 0) return undefined;

      // Near the ceiling the replacement is shorter than a full window; at it, none is
      // issued and the session ends with its current `exp`.
      const lifetime = Math.min(policy.idleSeconds, remaining);
      const { iat: _iat, exp: _exp, jti: _jti, ...rest } = claims;
      const jti = crypto.randomUUID();
      const token = await this.issue({ ...rest, jti }, now, lifetime);
      if (!token) return undefined;

      return { token, claims: { ...rest, jti, iat: now, exp: now + lifetime } };
    },

    cookie(token, maxAgeSeconds = current.idleSeconds) {
      return [
        `${COOKIE}=${token}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${maxAgeSeconds}`,
        ...(secure ? ["Secure"] : []),
      ].join("; ");
    },

    clearCookie() {
      return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
    },
  };
}

/** The cookie's payload: `signedInAt` is absent from cookies issued before renewal existed. */
type ParsedSession = Omit<SessionClaims, "signedInAt"> & { signedInAt?: number };

function isSession(value: unknown): value is ParsedSession {
  if (typeof value !== "object" || value === null) return false;
  const claims = value as Record<string, unknown>;

  return (
    typeof claims.sub === "string" &&
    claims.sub !== "" &&
    typeof claims.login === "string" &&
    claims.login !== "" &&
    Array.isArray(claims.groups) &&
    claims.groups.every((group) => typeof group === "string") &&
    (claims.signedInAt === undefined || typeof claims.signedInAt === "number") &&
    typeof claims.jti === "string" &&
    claims.jti !== "" &&
    typeof claims.iat === "number" &&
    Number.isFinite(claims.iat) &&
    typeof claims.exp === "number" &&
    Number.isFinite(claims.exp)
  );
}

export function claimsFromSession(session: SessionClaims): TokenClaims {
  return {
    sub: session.sub,
    login: session.login,
    ...(session.name ? { name: session.name } : {}),
    ...(session.email ? { email: session.email } : {}),
    groups: session.groups,
    exp: session.exp,
    iat: session.iat,
  };
}

export { ABSOLUTE_MAX_AGE, type SessionLifetime } from "./lifetime";
export type { SessionClaims, SessionService } from "./types";
