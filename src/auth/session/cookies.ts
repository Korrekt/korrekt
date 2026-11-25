/** The cookie's name, its base64url helpers and how a `Cookie` header is read. */

export const COOKIE = "korrekt_session";
export const PROTECTED = new TextEncoder().encode(
  JSON.stringify({ alg: "dir", enc: "A256GCM", typ: "JWT" }),
) as Uint8Array<ArrayBuffer>;
export const PROTECTED_B64 = PROTECTED.toBase64()
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");

export function b64url(bytes: Uint8Array): string {
  return bytes.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.fromBase64(
      standard.padEnd(Math.ceil(standard.length / 4) * 4, "="),
    ) as Uint8Array<ArrayBuffer>;
  } catch {
    return undefined;
  }
}

export function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}
