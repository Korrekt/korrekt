/** One-time sign-in codes: minting, hashing and constant-time comparison (0074). */

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normaliseCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function generateCode(length: number, group: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  const chars = [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]);
  const groups: string[] = [];
  for (let index = 0; index < chars.length; index += group) {
    groups.push(chars.slice(index, index + group).join(""));
  }
  return groups.join("-");
}

/** `id` is the per-row salt: two people with code 123456 do not share a hash. */
export async function hashCode(id: string, code: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${id}:${normaliseCode(code)}`),
  );
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function codeMatches(id: string, code: string, hash: string): Promise<boolean> {
  const candidate = await hashCode(id, code);
  if (candidate.length !== hash.length) return false;
  let difference = 0;
  for (let index = 0; index < candidate.length; index += 1) {
    difference |= candidate.charCodeAt(index) ^ hash.charCodeAt(index);
  }
  return difference === 0;
}

export function canonicalEmail(address: string): string {
  return address.trim().toLowerCase();
}
