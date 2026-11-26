import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { config } from "../../../config";
import type { ReleaseAsset, ReleaseRecord } from "../../../store/types";
import {
  apiUrl,
  htmlUrl,
  iso,
  nodeId,
  numericId,
  userJson,
  type ApiContext,
  type ApiDeps,
} from "../helpers";

export async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

export async function assetJson(
  deps: ApiDeps,
  key: string,
  release: ReleaseRecord,
  asset: ReleaseAsset,
) {
  return {
    url: apiUrl(deps, `/repos/${key}/releases/assets/${numericId(asset.id)}`),
    browser_download_url: `${htmlUrl(deps, `/${key}/releases/download/${release.tagName}`)}/${encodeURIComponent(asset.name)}`,
    id: numericId(asset.id),
    node_id: nodeId("ReleaseAsset", asset.id),
    name: asset.name,
    label: "",
    state: "uploaded",
    content_type: asset.contentType,
    size: asset.size,
    download_count: asset.downloadCount,
    created_at: iso(asset.createdAt),
    updated_at: iso(asset.createdAt),
    uploader: await userJson(deps, release.author.login),
  };
}

export async function releaseJson(deps: ApiDeps, key: string, release: ReleaseRecord) {
  return {
    url: apiUrl(deps, `/repos/${key}/releases/${numericId(release.id)}`),
    assets_url: apiUrl(deps, `/repos/${key}/releases/${numericId(release.id)}/assets`),
    upload_url: `${apiUrl(deps, `/repos/${key}/releases/${numericId(release.id)}/assets`)}{?name,label}`,
    html_url: htmlUrl(deps, `/${key}/releases/tag/${release.tagName}`),
    id: numericId(release.id),
    node_id: nodeId("Release", release.id),
    author: await userJson(deps, release.author.login),
    tag_name: release.tagName,
    target_commitish: release.target,
    name: release.name || release.tagName,
    draft: release.draft,
    prerelease: release.prerelease,
    created_at: iso(release.createdAt),
    published_at: release.publishedAt ? iso(release.publishedAt) : null,
    assets: await Promise.all(release.assets.map((asset) => assetJson(deps, key, release, asset))),
    tarball_url: null,
    zipball_url: null,
    body: release.body,
  };
}

export async function findRelease(
  repo: ReturnType<ApiDeps["store"]["repo"]>,
  id: number,
): Promise<ReleaseRecord | undefined> {
  return (await repo.releases.list()).find((release) => numericId(release.id) === id);
}

/** Also used by the importer, so an imported asset lands on the same path the API serves. */
export function safeName(name: string): string {
  return name.replace(/[\\/]/g, "_").replace(/^\.+/, "_");
}

/**
 * A `Content-Disposition` for a stored file whose name a person chose (0095).
 *
 * The name is user input, and the header has no escaping to fall back on: a quote ends
 * the parameter early and a CR/LF makes the runtime refuse the response outright, which
 * is a 500 on a download rather than an answer. Controls are removed rather than escaped,
 * the quoted parameter carries an ASCII fallback, and RFC 5987 `filename*` carries the
 * real name so a non-ASCII one still arrives intact.
 */
export function contentDisposition(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "");
  const escaped = cleaned.replace(/[\\"]/g, (character) => `\\${character}`);
  const fallback = escaped.replace(/[^\x20-\x7e]/g, "_") || "attachment";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(cleaned)}`;
}

/** The cap, in the unit the refusal names. */
export function maxAssetMiB(): number {
  return Math.floor(config.maxAssetBytes / (1024 * 1024));
}

/**
 * Where an asset lands before it is stored: beside the store, on the same volume, so a
 * large upload does not fill a container's temporary directory.
 */
export function uploadDir(deps: ApiDeps): string {
  try {
    return join(dirname(deps.store.avatarDir()), "tmp");
  } catch {
    return join(config.dataDir, "tmp");
  }
}

/**
 * Streams a request body to a temporary file, refusing to buffer it.
 *
 * Returns the path and the size that actually arrived. The caller removes the file, in a
 * `finally` that also covers the store failing.
 */
export async function receiveToFile(
  body: ReadableStream<Uint8Array> | null,
  dir: string,
): Promise<{ path: string; size: number }> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `asset-${crypto.randomUUID()}`);
  if (body) await Bun.write(path, new Response(body));
  else await Bun.write(path, new Uint8Array());
  return { path, size: Bun.file(path).size };
}
