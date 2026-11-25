import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split(".").map(Number);
    const [a = 0, b = 0] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(lower)) return true;
    if (lower.startsWith("ff")) return true;
    if (lower.startsWith("::ffff:")) return isPrivateAddress(lower.slice("::ffff:".length));
    return false;
  }
  return false;
}

/**
 * Refuse targets that would let a repository owner probe the host network.
 * DNS is resolved here to catch a name that points at a private address; the
 * request itself resolves again, so this is a guard, not a hard guarantee.
 */
export async function privateTargetReason(
  url: URL,
  allowPrivate: boolean,
): Promise<string | undefined> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "webhook URL must be http or https";
  }
  if (url.username || url.password) return "webhook URL must not contain credentials";
  if (allowPrivate) return undefined;

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return "webhook URL points at a private address";
  }
  if (isPrivateAddress(host)) return "webhook URL points at a private address";

  if (isIP(host) === 0) {
    try {
      const addresses = await lookup(host, { all: true, verbatim: true });
      if (addresses.some((entry) => isPrivateAddress(entry.address))) {
        return "webhook URL resolves to a private address";
      }
    } catch {
      return "webhook host could not be resolved";
    }
  }
  return undefined;
}
