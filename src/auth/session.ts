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
    claims: Omit<SessionClaims, "iat" | "exp" | "jti"> & { jti?: string },
    now: number,
    maxAgeSeconds?: number,
  ): Promise<string | undefined>;
  verify(token: string, now: number): Promise<SessionClaims | undefined>;
  fromRequest(headers: Headers, now: number): Promise<SessionClaims | undefined>;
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
  isRevoked?: (jti: string) => boolean;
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

      const payload: SessionClaims = {
        ...claims,
        jti: (claims as { jti?: string }).jti ?? crypto.randomUUID(),
        iat: now,
        exp: now + maxAgeSeconds,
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
      if (input.isRevoked?.(parsed.jti)) return undefined;
      return parsed;
    },

    async fromRequest(headers, now) {
      const token = cookieValue(headers.get("cookie"), COOKIE);
      if (!token) return undefined;
      return this.verify(token, now);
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

function isSession(value: unknown): value is SessionClaims {
  if (typeof value !== "object" || value === null) return false;
  const claims = value as Record<string, unknown>;

  return (
    typeof claims.sub === "string" &&
    claims.sub !== "" &&
    typeof claims.login === "string" &&
    claims.login !== "" &&
    Array.isArray(claims.groups) &&
    claims.groups.every((group) => typeof group === "string") &&
    typeof claims.jti === "string" &&
    claims.jti !== "" &&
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
