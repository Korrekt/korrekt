/**
 * A short-lived sealed cookie value (AES-GCM, key derived from a secret).
 *
 * Used for the OIDC state, nonce and PKCE verifier. It is deliberately
 * separate from the session cookie: these values live for ten minutes and
 * must never be reused as a session.
 */

export interface SealedStore {
  readonly enabled: boolean;
  seal(value: unknown, now: number, ttlSeconds?: number): Promise<string | undefined>;
  open(token: string, now: number): Promise<unknown | undefined>;
}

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

export function createSealedStore(secret: string | undefined): SealedStore {
  const enabled = typeof secret === "string" && secret !== "";
  const key = enabled
    ? (new Uint8Array(
        new Bun.CryptoHasher("sha256").update(secret as string).digest(),
      ) as Uint8Array<ArrayBuffer>)
    : undefined;

  return {
    enabled,

    async seal(value, now, ttlSeconds = 600) {
      if (!key) return undefined;

      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plaintext = new TextEncoder().encode(
        JSON.stringify({ value, exp: now + ttlSeconds }),
      );
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
          plaintext,
        ),
      );

      const ciphertext = sealed.subarray(0, sealed.length - TAG_BYTES);
      const tag = sealed.subarray(sealed.length - TAG_BYTES);
      return `v1.${b64url(iv)}.${b64url(ciphertext)}.${b64url(tag)}`;
    },

    async open(token, now) {
      if (!key) return undefined;

      const parts = token.split(".");
      if (parts.length !== 4 || parts[0] !== "v1") return undefined;

      const iv = unb64url(parts[1] ?? "");
      const ciphertext = unb64url(parts[2] ?? "");
      const tag = unb64url(parts[3] ?? "");
      if (!iv || !ciphertext || !tag) return undefined;

      const sealed = new Uint8Array(ciphertext.length + tag.length);
      sealed.set(ciphertext, 0);
      sealed.set(tag, ciphertext.length);

      let plaintext: ArrayBuffer;
      try {
        plaintext = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv },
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

      if (typeof parsed !== "object" || parsed === null) return undefined;
      const payload = parsed as { value?: unknown; exp?: unknown };
      if (typeof payload.exp !== "number" || payload.exp <= now) return undefined;
      return payload.value;
    },
  };
}
