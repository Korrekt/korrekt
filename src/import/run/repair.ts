/**
 * Finishing a release an earlier run left short of a file.
 *
 * This is the one place import writes to a release it wrote before, and it only appends an
 * asset under the id derived from the source's, never touching one that exists (0068).
 */

import { putWithAuditInput } from "../../api/v3/helpers";
import { safeName } from "../../api/v3/releases";
import { assetKey } from "../../store/objects";
import { ConflictError } from "../../store/jsonl";
import { ledgerKey, type ImportLedgerEntry } from "../ledger";
import type { SourceClient, SourceRelease, SourceReleaseAsset } from "../source";
import type { Actor, ReleaseAsset, ReleaseRecord } from "../../store/types";
import { isImportedRelease, prepareAsset, recordAssetLedger, type PreparedAsset } from "./assets";
import { IMPORT_ACTOR, fail, noteExisting, skip, stableTargetId } from "./shared";
import type { Context } from "./types";

export function releaseRecord(
  context: Context,
  release: SourceRelease,
  author: Actor,
  targetId: string,
  defaultBranch: string,
  assets: ReleaseAsset[],
): ReleaseRecord {
  return {
    id: targetId,
    version: 1,
    tagName: release.tagName,
    name: release.name || release.tagName,
    body: release.body,
    draft: release.draft,
    prerelease: release.prerelease,
    target: release.targetCommitish || defaultBranch,
    author,
    createdAt: release.createdAt ?? context.now(),
    // A draft has not been published; carrying a publish time for one would make it look
    // published to every reader that asks.
    ...(release.draft ? {} : { publishedAt: release.publishedAt ?? release.createdAt }),
    assets,
  };
}

/**
 * Finishes an asset the source had but an earlier run did not manage to store.
 *
 * This is the one place import writes to a release it wrote before. It appends a file the
 * same run was meant to carry, under the id derived from the source asset, and never
 * touches an existing asset or a release somebody here edited. A release that changed at
 * the source is left exactly as imported (rule 1: the copy is taken once).
 */
export async function repairReleaseAssets(
  context: Context,
  source: SourceClient,
  release: SourceRelease,
  entry: ImportLedgerEntry | undefined,
  stored: ReleaseRecord,
  targetId: string,
): Promise<void> {
  const where = `release ${release.tagName || release.id}`;
  const pending: SourceReleaseAsset[] = [];

  for (const asset of release.assets) {
    const assetId = stableTargetId("asset", asset.id);
    const name = safeName(asset.name) || assetId;
    if (context.entries.has(ledgerKey("asset", asset.id))) {
      if (
        !context.dryRun &&
        (await context.repository.objects.head(
          assetKey(context.repository.key, targetId, `${assetId}-${name}`),
        )) === undefined
      ) {
        context.report.notes.push(
          `asset "${asset.name}" on ${where} is in the ledger but its file is missing on disk`,
        );
      }
      noteExisting(context, {
        type: "asset",
        sourceId: asset.id,
        targetKind: "asset",
        targetId: assetId,
      });
      continue;
    }

    if (!stored.assets.some((candidate) => candidate.id === assetId)) {
      pending.push(asset);
      continue;
    }

    // The record was written before the ledger row (a crash between the two). The bytes
    // should be on disk; if they are not, this fetches them under the same id.
    if (context.dryRun) {
      context.report.tallies.asset.existing += 1;
      continue;
    }
    const prepared = await prepareAsset(context, source, targetId, asset);
    if (!prepared) continue;
    await recordAssetLedger(context, asset, assetId);
    context.report.tallies.asset.existing += 1;
  }

  if (pending.length === 0) return;

  const changed =
    entry?.sourceUpdatedAt !== undefined &&
    release.updatedAt !== undefined &&
    release.updatedAt > entry.sourceUpdatedAt;
  if (changed) {
    for (const asset of pending) {
      skip(
        context,
        "asset",
        asset.id,
        `${where} changed at the source since it was imported, so its new asset was not fetched`,
      );
    }
    return;
  }

  if (!isImportedRelease(stored)) {
    context.report.notes.push(
      `${where} was here before the import; its ${pending.length} asset(s) were not fetched`,
    );
    return;
  }

  if (context.dryRun) {
    for (const asset of pending) {
      context.report.tallies.asset.imported += 1;
      context.report.wouldCreate.push({
        type: "asset",
        id: asset.id,
        label: `asset "${asset.name}" on ${where}`,
      });
    }
    return;
  }

  const prepared: PreparedAsset[] = [];
  for (const asset of pending) {
    const next = await prepareAsset(context, source, targetId, asset);
    if (next) prepared.push(next);
  }
  if (prepared.length === 0) return;

  const updated: ReleaseRecord = {
    ...stored,
    assets: [...stored.assets, ...prepared.map((asset) => asset.record)],
    version: stored.version + 1,
  };
  try {
    await putWithAuditInput(
      { store: context.store },
      context.repository.releases,
      updated,
      stored.version,
      {
        at: context.now(),
        actor: { sub: IMPORT_ACTOR.sub, login: IMPORT_ACTOR.login },
        action: "import.record",
        scope: context.targetKey,
        target: `${where} asset`,
        detail: {
          source: context.sourceBase,
          source_type: "release",
          source_id: release.id,
          target_kind: "release",
          target_id: targetId,
        },
      },
    );
  } catch (error) {
    if (error instanceof ConflictError) {
      context.report.notes.push(
        `${where} changed here while its missing assets were being added; they were left on disk`,
      );
      return;
    }
    fail(context, "release", release.id, error);
    return;
  }
  for (const asset of prepared) {
    await recordAssetLedger(context, asset.source, asset.record.id);
    context.report.tallies.asset.imported += 1;
  }
}
