import type { TokenClaims } from "../enroute/hooks/token";

/**
 * The browser session cookie (D3).
 *
 * A compact JWE with `dir` + `A256GCM`: the payload is encrypted, not merely
 * signed, so a group list cannot be read or edited by the browser. The key is
 * derived from `KORREKT_SESSION_SECRET`; there is no session table.
 */

export interface SessionClaims {
  sub: string;
  login: string;
  name?: string;
  email?: string;
  groups: string[];
  /**
   * When this browser first signed in. Carried inside the token, not in the store, so a
   * renewal cannot extend the absolute lifetime (D3: the cookie *is* the session).
   */
  signedInAt: number;
  /**
   * The session's own identifier, in the same space as an access token's `jti` (D24), so
   * "sign out everywhere" is the revocation list rather than a second mechanism.
   */
  jti: string;
  iat: number;
  exp: number;
}

export interface SessionService {
  readonly enabled: boolean;
  issue(
    claims: Omit<SessionClaims, "iat" | "exp" | "jti" | "signedInAt"> & {
      jti?: string;
      signedInAt?: number;
    },
    now: number,
    maxAgeSeconds?: number,
  ): Promise<string | undefined>;
  verify(token: string, now: number): Promise<SessionClaims | undefined>;
  fromRequest(headers: Headers, now: number): Promise<SessionClaims | undefined>;
  /** True once the session is past half its life and still short of the absolute ceiling. */
  shouldRenew(claims: SessionClaims, now: number): boolean;
  /**
   * Re-issue a live session with a fresh `jti` and expiry. The caller revokes the old `jti`
   * and records the new one, so "sign out everywhere" still sees this browser.
   */
  renew(
    claims: SessionClaims,
    now: number,
  ): Promise<{ token: string; claims: SessionClaims } | undefined>;
  cookie(token: string, maxAgeSeconds?: number): string;
  clearCookie(): string;
}

const COOKIE = "korrekt_session";
const PROTECTED = new TextEncoder().encode(
  JSON.stringify({ alg: "dir", enc: "A256GCM", typ: "JWT" }),
) as Uint8Array<ArrayBuffer>;
const PROTECTED_B64 = PROTECTED.toBase64()
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");
const MAX_AGE = 8 * 60 * 60;
/**
 * The token is replaced once it is older than this: a person who works through the day is
 * no longer signed out mid-action, while a browser left alone still dies within `MAX_AGE`.
 */
const RENEW_AFTER = MAX_AGE / 2;
/**
 * The ceiling from first sign-in. A sliding window must still end, or a stolen cookie is
 * valid for as long as its thief keeps using it. Thirty days matches the access-token
 * default and the revocation records the store already writes.
 */
export const ABSOLUTE_MAX_AGE = 30 * 86_400;
const TAG_BYTES = 16;

function b64url(bytes: Uint8Array): string {
  return bytes.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.fromBase64(
      standard.padEnd(Math.ceil(standard.length / 4) * 4, "="),
    ) as Uint8Array<ArrayBuffer>;
  } catch {
    return undefined;
  }
}

function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

export function createSessionService(input: {
  secret: string | undefined;
  publicUrl: string;
  /** Revoked `jti`s, shared with access tokens (D24). */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
}): SessionService {
  const enabled = typeof input.secret === "string" && input.secret !== "";
  const key = enabled
    ? (new Uint8Array(
        new Bun.CryptoHasher("sha256").update(input.secret as string).digest(),
      ) as Uint8Array<ArrayBuffer>)
    : undefined;
  const secure = input.publicUrl.startsWith("https://");

  return {
    enabled,

    async issue(claims, now, maxAgeSeconds = MAX_AGE) {
      if (!key) return undefined;

      const signedInAt = claims.signedInAt ?? now;
      const lifetime = Math.min(maxAgeSeconds, signedInAt + ABSOLUTE_MAX_AGE - now);
      if (lifetime <= 0) return undefined;

      const payload: SessionClaims = {
        ...claims,
        signedInAt,
        jti: (claims as { jti?: string }).jti ?? crypto.randomUUID(),
        iat: now,
        exp: now + lifetime,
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
      if (now - claims.iat < RENEW_AFTER) return false;
      // Rotate only when the replacement actually buys more time: near the ceiling it would
      // revoke a live `jti` for a cookie that expires at the same moment.
      return Math.min(now + MAX_AGE, claims.signedInAt + ABSOLUTE_MAX_AGE) > claims.exp;
    },

    async renew(claims, now) {
      const remaining = claims.signedInAt + ABSOLUTE_MAX_AGE - now;
      if (remaining <= 0) return undefined;

      // Near the ceiling the replacement is shorter than a full window; at it, none is
      // issued and the session ends with its current `exp`.
      const lifetime = Math.min(MAX_AGE, remaining);
      const { iat: _iat, exp: _exp, jti: _jti, ...rest } = claims;
      const jti = crypto.randomUUID();
      const token = await this.issue({ ...rest, jti }, now, lifetime);
      if (!token) return undefined;

      return { token, claims: { ...rest, jti, iat: now, exp: now + lifetime } };
    },

    cookie(token, maxAgeSeconds = MAX_AGE) {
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
      return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${
        secure ? "; Secure" : ""
      }`;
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
