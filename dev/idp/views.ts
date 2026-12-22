import type { MockIdentity } from "./identities";

export const html = (title: string, body: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>
       <style>
         body { font: 16px/1.5 ui-monospace, monospace; margin: 3rem auto; max-width: 34rem; }
         fieldset { border: 1px solid #ccc; margin-bottom: 1rem; }
         label { display: block; margin: .35rem 0; }
         button { font: inherit; padding: .4rem 1rem; }
         code { background: #f2f2f2; padding: 0 .25rem; }
       </style>
       <h1>${title}</h1>${body}`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );

/**
 * Attribute-encode text for a double-quoted HTML attribute.
 *
 * The query names on the authorize URL come from whoever built the link, and the form
 * carries them forward as hidden inputs. A name holding a quote would close the attribute
 * and write markup into the page, so it is encoded rather than trusted.
 */
function attr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");
}

export function identityForm(identities: MockIdentity[], params: URLSearchParams): Response {
  const rows = identities
    .map(
      (identity) => `<label>
          <input type="radio" name="login" value="${identity.login}"
            ${identity.login === "octocat" ? "checked" : ""}>
          <strong>${identity.login}</strong> — ${identity.name ?? ""}
          <span>groups: <code>${identity.groups.join(" ") || "(none)"}</code></span>
        </label>`,
    )
    .join("");

  const hidden = [...params.entries()]
    .filter(([key]) => key !== "login" && key !== "groups")
    .map(([key, value]) => `<input type="hidden" name="${attr(key)}" value="${attr(value)}">`)
    .join("");

  return html(
    "Sign in",
    `<form method="post" action="/authorize">
         ${hidden}
         <fieldset><legend>Choose an identity</legend>${rows}</fieldset>
         <label>Groups override <input name="groups" placeholder="korrekt:acme:read, ..."></label>
         <button type="submit">Continue</button>
       </form>`,
  );
}

/** A hostname entry, or a leading-dot suffix, on any port and on http or https. */
function hostAllowed(host: string, entry: string): boolean {
  return entry.startsWith(".") ? host.endsWith(entry) : host === entry;
}

/**
 * The redirect target, or undefined when its origin is not on the allowlist.
 *
 * Without an allowlist any site can send a victim here with a redirect target of its own
 * and get them bounced off-site from a URL that looks like ours.
 */
export function allowedRedirect(target: string, allowedOrigins: string[]): string | undefined {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  return allowedOrigins.some((entry) =>
    hostAllowed(host, entry.replace(/^\[(.*)\]$/, "$1").toLowerCase()),
  )
    ? target
    : undefined;
}

export function redirectWith(
  redirectUri: string,
  params: Record<string, string | undefined>,
): Response {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return Response.redirect(url.toString(), 302);
}
