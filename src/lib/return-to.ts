/**
 * Where a write sends the reader: a path on this site, or nothing (0112).
 *
 * The field is attacker-controlled — a form can be posted by anyone — so a redirect taken
 * from it is an open redirect unless it is checked. An absolute URL (`https://evil.example`)
 * and a scheme-relative one (`//evil.example`) are refused by requiring exactly one leading
 * slash: a scheme cannot follow a single `/` without the second one making the value a host.
 * A backslash is refused too, because browsers normalise it to `/` and `/\evil.example`
 * arrives as `//evil.example` once the address bar parses it.
 *
 * Control characters are refused as well; a `\r\n` in a `Location` header is a header
 * injection, not a path.
 */
export function returnPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim();
  if (!path.startsWith("/") || path.startsWith("//")) return undefined;
  if (path.includes("\\")) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(path)) return undefined;
  return path;
}
