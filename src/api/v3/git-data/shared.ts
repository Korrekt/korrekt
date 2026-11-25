import type { Context } from "hono";

export function restAfterRepoPath(
  c: { req: { path: string; param: (name: string) => string | undefined } },
  suffix: string,
): string {
  const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}${suffix}`;
  const index = c.req.path.indexOf(marker);
  if (index === -1) return "";
  return decodeURIComponent(c.req.path.slice(index + marker.length).replace(/^\/+/, ""));
}

export async function readJson(c: Context): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}
