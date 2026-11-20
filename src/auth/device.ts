/**
 * The OAuth device flow that `gh auth login --hostname` speaks (D34).
 *
 * The person types a short code, the client polls with a long secret, and only an
 * approved record ever yields a token. Nothing here decides who someone is: the
 * approval binds the *browser session's* claims to the code.
 */

/** Ambiguous characters are left out: this is read off a screen and typed by hand. */
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

export const DEVICE_CODE_TTL_SECONDS = 15 * 60;
export const DEVICE_CODE_INTERVAL_SECONDS = 5;

export function newUserCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((byte) => USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export function newDeviceCode(): string {
  return crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
}

/** `abcd-1234`, `ABCD1234` and `abcd 1234` are the same code. */
export function normaliseUserCode(input: string): string {
  const raw = input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}
