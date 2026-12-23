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

/** How many rows a console list reveals before it asks to load more. */
export const LIST_PAGE_SIZE = 10;
