/**
 * The per-repository and per-organisation reads: assets, the organisation, its teams,
 * collaborators and hooks. Split out of the client so the request path and the resource
 * shapes stay legible side by side (0068).
 */

import { rename, unlink } from "node:fs/promises";

import type { SourceRequests } from "./client";
import { DOWNLOAD_TIMEOUT_MS, SourceError, object, text, user } from "./shared";
import { sourcePermission } from "./parse";
import type {
  SourceCollaborator,
  SourceHook,
  SourceOrganisation,
  SourceReleaseAsset,
  SourceTeam,
} from "./types";
/** Writes one asset's bytes to `path` and measures them; a killed process leaves `.part`. */
export async function downloadAsset(
  requests: SourceRequests,
  asset: SourceReleaseAsset,
  path: string,
): Promise<{ size: number; contentType: string }> {
  const { apiBase, token, fetch: doFetch } = requests;
  if (!asset.downloadUrl) {
    throw new SourceError(`the source did not name a download URL for asset "${asset.name}"`);
  }
  // A relative URL is resolved against the API root; both products usually give an
  // absolute one, but a reverse proxy rewriting the host should still work.
  const url = new URL(asset.downloadUrl, apiBase);
  let response: Response;
  try {
    response = await doFetch(url.toString(), {
      method: "GET",
      headers: {
        Accept: "*/*",
        Authorization: `token ${token}`,
        "User-Agent": "korrekt-import",
      },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      // A cross-origin redirect (GitHub sends the bytes to a signed storage host)
      // drops `Authorization` per the fetch spec, which is what makes it work: the
      // signature is the credential, and the source token is not handed to storage.
      redirect: "follow",
    });
  } catch (error) {
    throw new SourceError(
      `asset "${asset.name}" could not be reached: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).trim().slice(0, 300);
    throw new SourceError(
      `the source answered ${response.status} for asset "${asset.name}"${
        detail ? `: ${detail}` : ""
      }`,
      response.status,
    );
  }
  const contentType =
    response.headers.get("content-type") || asset.contentType || "application/octet-stream";
  // Written beside the destination and renamed: a killed process leaves `.part`, which
  // the caller does not mistake for a finished asset.
  const partial = `${path}.part`;
  let size: number;
  try {
    size = await Bun.write(partial, response);
    await rename(partial, path);
  } catch (error) {
    await unlink(partial).catch(() => {});
    throw new SourceError(
      `asset "${asset.name}" could not be written to ${path}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return { size, contentType };
}
/** The owner as an organisation, or undefined when the owner is a person. */
export async function sourceOrganisation(
  requests: SourceRequests,
  owner: string,
): Promise<SourceOrganisation | undefined> {
  const { page, request, rows } = requests;
  let raw: Record<string, unknown> | undefined;
  try {
    raw = object((await request(`/orgs/${encodeURIComponent(owner)}`)).body);
  } catch (error) {
    // A 404 is the honest answer for a personal owner: there is no organisation.
    if (error instanceof SourceError && error.status === 404) return undefined;
    throw error;
  }
  if (!raw) return undefined;
  const key = text(raw.login) || text(raw.username) || owner;
  const members = rows(await page(`/orgs/${encodeURIComponent(owner)}/members`), (entry) =>
    user(entry),
  ).map((entry) => entry.login);
  let admins: string[] = [];
  try {
    // GitHub understands `role=admin`; Forgejo answers the same member list, so the
    // filter is a no-op there and the importer asks for an admin explicitly.
    admins = rows(
      await page(`/orgs/${encodeURIComponent(owner)}/members`, { role: "admin" }),
      (entry) => user(entry),
    ).map((entry) => entry.login);
  } catch {
    admins = [];
  }
  return {
    key,
    name: text(raw.name) || text(raw.full_name) || key,
    description: text(raw.description),
    members,
    admins,
  };
}
/** Teams of that organisation that can use this repository, with their members. */
export async function sourceTeams(requests: SourceRequests, owner: string): Promise<SourceTeam[]> {
  const { page, repository, rows } = requests;
  let values: unknown[];
  try {
    values = await page(`/orgs/${encodeURIComponent(owner)}/teams`);
  } catch (error) {
    // A token that cannot read the organisation's teams is not a reason to abandon
    // the repository import; the report says nothing arrived.
    if (error instanceof SourceError && (error.status === 403 || error.status === 404)) {
      return [];
    }
    throw error;
  }
  const teams: SourceTeam[] = [];
  for (const value of values) {
    const raw = object(value);
    if (!raw) continue;
    const id = text(raw.id) || text(raw.slug);
    const slug =
      text(raw.slug) ||
      text(raw.name)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-");
    if (!id || !slug) continue;
    let repos: unknown[] = [];
    try {
      repos = await page(`/teams/${encodeURIComponent(id)}/repos`);
    } catch {
      // The team's repository list is what decides whether it matters here. A refusal
      // means "unknown", and importing a grant nobody asked for is worse than none.
      continue;
    }
    const usesRepository = repos.some(
      (entry) => text(object(entry)?.full_name).toLowerCase() === repository.toLowerCase(),
    );
    if (!usesRepository) continue;
    const members = rows(await page(`/teams/${encodeURIComponent(id)}/members`), (entry) =>
      user(entry),
    ).map((entry) => entry.login);
    let maintainers: string[] = [];
    try {
      maintainers = rows(
        await page(`/teams/${encodeURIComponent(id)}/members`, { role: "maintainer" }),
        (entry) => user(entry),
      ).map((entry) => entry.login);
    } catch {
      maintainers = [];
    }
    teams.push({
      id,
      slug,
      name: text(raw.name) || slug,
      description: text(raw.description),
      members,
      maintainers,
      permission: sourcePermission(raw.permission),
    });
  }
  return teams;
}
/** Per-user grants, with the role read from the single-record route when the list lacks it. */
export async function sourceCollaborators(
  requests: SourceRequests,
  basePath: string,
): Promise<SourceCollaborator[]> {
  const { page, request } = requests;
  const values = await page(`${basePath}/collaborators`);
  const collaborators: SourceCollaborator[] = [];
  for (const value of values) {
    const raw = object(value);
    const login = raw ? text(raw.login) : "";
    if (!raw || !login) continue;
    let permissions = object(raw.permissions);
    if (!permissions) {
      // The list does not carry a role in every product version; the single-record
      // route does, and it is one request per collaborator rather than a guess.
      try {
        permissions = object(
          (await request(`${basePath}/collaborators/${encodeURIComponent(login)}`)).body,
        )?.permissions as Record<string, unknown> | undefined;
      } catch {
        permissions = undefined;
      }
    }
    const permission = permissions
      ? sourcePermission(
          permissions.admin === true
            ? "admin"
            : permissions.maintain === true || permissions.push === true
              ? "write"
              : "read",
        )
      : "read";
    collaborators.push({ login, permission });
  }
  return collaborators;
}
/** Repository hooks, without their secrets: neither product returns one. */
export async function sourceHooks(
  requests: SourceRequests,
  basePath: string,
): Promise<SourceHook[]> {
  const { page } = requests;
  const values = await page(`${basePath}/hooks`);
  const hooks: SourceHook[] = [];
  for (const value of values) {
    const raw = object(value);
    if (!raw) continue;
    const config = object(raw.config);
    const url = config ? text(config.url) : "";
    if (!url) continue;
    const events = Array.isArray(raw.events)
      ? raw.events.filter((entry): entry is string => typeof entry === "string")
      : [];
    hooks.push({
      id: text(String(raw.id ?? "")),
      url,
      events,
      active: raw.active !== false,
    });
  }
  return hooks;
}
