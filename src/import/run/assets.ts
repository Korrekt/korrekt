/** Release assets: where their bytes land, and how a resumed transfer is trusted (0068). */

import { rmSync } from "node:fs";

import { safeName } from "../../api/v3/releases";
import { assetKey } from "../../store/objects";
import type { SourceClient, SourceReleaseAsset } from "../source";
import type { ReleaseAsset, ReleaseRecord } from "../../store/types";
import { fail, fileSize, remember, stableTargetId, stagingPath } from "./shared";
import type { Context } from "./types";

export function plannedAsset(
  targetReleaseId: string,
  asset: SourceReleaseAsset,
  now: number,
): ReleaseAsset {
  const id = stableTargetId("asset", asset.id);
  const name = safeName(asset.name) || id;
  return {
    id,
    name,
    // The source's size is a plan only; the bytes are measured after they land.
    size: asset.size ?? 0,
    contentType: asset.contentType ?? "application/octet-stream",
    path: `${targetReleaseId}/${id}-${name}`,
    downloadCount: asset.downloadCount ?? 0,
    createdAt: asset.createdAt ?? now,
  };
}

export interface PreparedAsset {
  source: SourceReleaseAsset;
  record: ReleaseAsset;
}

/**
 * Puts one asset's bytes where the release API serves them and describes the record.
 *
 * A failure is reported against the asset and returns undefined: one forbidden or missing
 * file must not stop the release, which still imports with whatever did land.
 */
export async function prepareAsset(
  context: Context,
  source: SourceClient,
  targetReleaseId: string,
  asset: SourceReleaseAsset,
): Promise<PreparedAsset | undefined> {
  const planned = plannedAsset(targetReleaseId, asset, context.now());
  const key = assetKey(context.repository.key, targetReleaseId, `${planned.id}-${planned.name}`);
  let size = (await context.repository.objects.head(key))?.size;
  if (size !== undefined && asset.size !== undefined && size !== asset.size) {
    // Trusting an object of the wrong length would import a truncated transfer as if it
    // were the asset. The source's size is not authoritative, but a disagreement is a
    // reason to fetch again rather than to keep guessing.
    context.report.notes.push(
      `asset "${asset.name}" left by an earlier run is ${size} bytes, not the source's ${asset.size}; fetching it again`,
    );
    size = undefined;
  }
  let contentType = planned.contentType;

  if (size === undefined) {
    // The download writes locally first, because the importer has always streamed to a
    // file and the object store takes a file without loading it into memory.
    const staging = stagingPath(context, targetReleaseId, key);
    const staged = await fileSize(staging);
    if (staged !== undefined && asset.size !== undefined && staged === asset.size) {
      // An interrupted transfer left complete bytes; storing them is the resume, and the
      // size agreeing with the source is what makes them trustworthy.
      await context.repository.objects.putFile(key, staging, contentType);
      size = staged;
      rmSync(staging, { force: true });
      context.report.notes.push(
        `asset "${asset.name}" resumed from bytes an earlier run left behind`,
      );
    } else {
      try {
        const written = await source.downloadAsset(asset, staging);
        await context.repository.objects.putFile(key, staging, written.contentType || contentType);
        size = written.size;
        contentType = written.contentType || contentType;
        rmSync(staging, { force: true });
      } catch (error) {
        // The staging file stays: the next run can resume the transfer.
        fail(context, "asset", asset.id, error);
        return undefined;
      }
    }
  } else {
    context.report.notes.push(`asset "${asset.name}" resumed from the object already stored`);
  }

  if (asset.size !== undefined && asset.size !== size) {
    context.report.notes.push(
      `asset "${asset.name}" is ${size} bytes here, but the source said ${asset.size}`,
    );
  }
  return { source: asset, record: { ...planned, size, contentType } };
}

export async function recordAssetLedger(
  context: Context,
  asset: SourceReleaseAsset,
  targetId: string,
): Promise<void> {
  await remember(context, {
    sourceBase: context.sourceBase,
    sourceType: "asset",
    sourceId: asset.id,
    repository: context.targetKey,
    targetKind: "asset",
    targetId,
    ...(asset.createdAt !== undefined ? { sourceUpdatedAt: asset.createdAt } : {}),
    importedAt: context.now(),
  });
}

export function isImportedRelease(release: ReleaseRecord): boolean {
  return release.author.sub.startsWith("import:");
}
