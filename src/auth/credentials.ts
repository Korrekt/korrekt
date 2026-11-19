/**
 * Pull an access token out of an `Authorization` header.
 *
 * Git sends `Basic base64(<user>:<password>)`; `gh` sends `Bearer`. The
 * username is ignored on purpose: the client is the one party that must not be
 * believed about who it is, so identity comes from the token's claims (D5).
 */
export function credentialFromAuthorization(
  authorization: string | null | undefined,
): string | undefined {
  if (!authorization) return undefined;

  const separator = authorization.indexOf(" ");
  if (separator === -1) return undefined;

  const scheme = authorization.slice(0, separator).toLowerCase();
  const value = authorization.slice(separator + 1).trim();
  if (value === "") return undefined;

  if (scheme === "bearer" || scheme === "token") return value;
  if (scheme !== "basic") return undefined;

  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.fromBase64(value));
  } catch {
    return undefined;
  }

  const colon = decoded.indexOf(":");
  return colon === -1 ? decoded : decoded.slice(colon + 1);
}
