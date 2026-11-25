export const OIDC_STATE_COOKIE = "korrekt_oidc_state";

export const THEME_COOKIE = "korrekt_theme";

export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

/**
 * A `next` parameter is only a path back to where the person was. Anything that could
 * leave this host — an absolute URL, `//evil.example`, a scheme — becomes the home page,
 * because a 303 to another origin is an open redirect.
 */
export function localPath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  return value;
}

/** How many rows a console list reveals before it asks to load more. */
export const LIST_PAGE_SIZE = 10;
