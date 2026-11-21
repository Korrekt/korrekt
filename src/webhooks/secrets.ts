/**
 * Webhook signing secrets at rest.
 *
 * The plaintext is needed on every delivery to compute the HMAC, so it cannot
 * be hashed. It is encrypted with a key derived from the session secret and a
 * separate domain label: leaking a session key must not directly yield webhook
 * secrets, and rotating the session secret invalidates stored webhook secrets
 * (they must be entered again).
 */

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

export interface WebhookSecretBox {
  readonly enabled: boolean;
  seal(plaintext: string): Promise<string>;
  open(ciphertext: string): Promise<string | undefined>;
}

/**
 * A domain label per kind of secret. Leaking a session key must not directly yield any of
 * these, and the same key material must not decrypt a value written for another purpose.
 */
function secretBox(label: string, secret: string | undefined): WebhookSecretBox {
  const enabled = typeof secret === "string" && secret !== "";
  const key = enabled
    ? (new Uint8Array(
        new Bun.CryptoHasher("sha256").update(`korrekt-${label}:${secret}`).digest(),
      ) as Uint8Array<ArrayBuffer>)
    : undefined;

  return {
    enabled,

    async seal(plaintext) {
      if (!key) throw new Error(`${label} encryption is not configured`);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
          new TextEncoder().encode(plaintext),
        ),
      );
      return `v1.${b64url(iv)}.${b64url(sealed.subarray(0, sealed.length - TAG_BYTES))}.${b64url(sealed.subarray(sealed.length - TAG_BYTES))}`;
    },

    async open(ciphertext) {
      if (!key || ciphertext === "") return undefined;
      const parts = ciphertext.split(".");
      if (parts.length !== 4 || parts[0] !== "v1") return undefined;

      const iv = unb64url(parts[1] ?? "");
      const body = unb64url(parts[2] ?? "");
      const tag = unb64url(parts[3] ?? "");
      if (!iv || !body || !tag) return undefined;

      const sealed = new Uint8Array(body.length + tag.length);
      sealed.set(body, 0);
      sealed.set(tag, body.length);
      try {
        const plaintext = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv },
          await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]),
          sealed,
        );
        return new TextDecoder().decode(plaintext);
      } catch {
        return undefined;
      }
    },
  };
}

/** Repository and group webhook signing secrets (0025). */
export function createWebhookSecretBox(secret: string | undefined): WebhookSecretBox {
  return secretBox("webhook-secret", secret);
}

/**
 * Push-mirror credentials (0048). A separate label because a write credential to somebody
 * else's server is a different class of secret from a webhook signing key.
 */
export function createMirrorCredentialBox(secret: string | undefined): WebhookSecretBox {
  return secretBox("mirror-credential", secret);
}
