import type { Actor, RepositoryMeta } from "../../store/types";
import { visibilityOf } from "../../store/types";

export const MAX_RESPONSE_BYTES = 4000;
export const MAX_REQUEST_CHARS = 20_000;
export const DELIVERIES_PER_HOOK = 50;
export const USER_AGENT = "Korrekt/0.1";

export function hashId(value: string): number {
  const hex = new Bun.CryptoHasher("sha256").update(value).digest("hex");
  return Number.parseInt(hex.slice(0, 8), 16) % 2_000_000_000;
}

export function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

export function repositoryJson(publicUrl: string, meta: RepositoryMeta) {
  const [owner = "", name = meta.key] = meta.key.split("/");
  return {
    id: hashId(meta.key),
    node_id: `R_${hashId(meta.key)}`,
    name,
    full_name: meta.key,
    private: visibilityOf(meta) !== "public",
    visibility: visibilityOf(meta),
    owner: {
      login: owner,
      id: hashId(`user:${owner}`),
      node_id: `U_${hashId(`user:${owner}`)}`,
      type: "User",
      html_url: `${publicUrl}/${owner}`,
    },
    html_url: `${publicUrl}/${meta.key}`,
    description: meta.description || null,
    default_branch: meta.defaultBranch,
    archived: meta.archived,
    created_at: iso(meta.createdAt),
    updated_at: iso(meta.updatedAt),
    pushed_at: iso(meta.updatedAt),
  };
}

export function organizationJson(publicUrl: string, group: string) {
  return {
    login: group,
    id: hashId(`group:${group}`),
    node_id: `O_${hashId(`group:${group}`)}`,
    url: `${publicUrl}/api/v3/orgs/${group}`,
    html_url: `${publicUrl}/groups/${group}`,
    description: null,
  };
}

export function senderJson(actor: Actor | undefined) {
  if (!actor) return undefined;
  return {
    login: actor.login,
    id: hashId(`user:${actor.login}`),
    node_id: `U_${hashId(`user:${actor.login}`)}`,
    type: "User",
    html_url: undefined,
  };
}

export function webhookSignature(secret: string, body: string): string {
  const digest = new Bun.CryptoHasher("sha256", secret).update(body).digest("hex");
  return `sha256=${digest}`;
}
