/** Releases, their assets, and what a rerun may still finish (0068). */

import { ledgerKey } from "../ledger";
import type { SourceClient } from "../source";
import type { ReleaseAsset } from "../../store/types";
import { plannedAsset, prepareAsset, recordAssetLedger, type PreparedAsset } from "./assets";
import { repairReleaseAssets, releaseRecord } from "./repair";
import { actorFor, importRecord, noteExisting, skip, stableTargetId } from "./shared";
import type { Context } from "./types";

export async function importReleases(
  context: Context,
  source: SourceClient,
  defaultBranch: string,
): Promise<void> {
  for (const release of await source.releases()) {
    const where = `release ${release.tagName || release.id}`;
    const entry = context.entries.get(ledgerKey("release", release.id));
    const targetId = entry?.targetId ?? stableTargetId("release", release.id);
    const stored = await context.repository.releases.get(targetId);

    if (entry || stored) {
      noteExisting(context, {
        type: "release",
        sourceId: release.id,
        ...(release.updatedAt !== undefined ? { sourceUpdatedAt: release.updatedAt } : {}),
        targetKind: "release",
        targetId,
      });
      if (!stored) {
        context.report.notes.push(
          `${where} is in the ledger but not in the store; its assets were left alone`,
        );
        continue;
      }
      if (!entry) context.report.preserved.push({ type: "release", id: release.id });
      await repairReleaseAssets(context, source, release, entry, stored, targetId);
      continue;
    }

    if (release.createdAt === undefined) {
      skip(context, "release", release.id, "the source release has no creation time");
      continue;
    }
    const author = actorFor(context, release.author, where);
    if (!author.ok) {
      skip(context, "release", release.id, author.reason);
      if (release.assets.length > 0) {
        context.report.notes.push(
          `${where} was not imported; its ${release.assets.length} asset(s) were not fetched`,
        );
      }
      continue;
    }

    const assets: ReleaseAsset[] = [];
    const prepared: PreparedAsset[] = [];
    for (const asset of release.assets) {
      if (context.entries.has(ledgerKey("asset", asset.id))) {
        noteExisting(context, {
          type: "asset",
          sourceId: asset.id,
          targetKind: "asset",
          targetId: stableTargetId("asset", asset.id),
        });
        continue;
      }
      if (context.dryRun) {
        assets.push(plannedAsset(targetId, asset, context.now()));
        context.report.tallies.asset.imported += 1;
        context.report.wouldCreate.push({
          type: "asset",
          id: asset.id,
          label: `asset "${asset.name}" on ${where}`,
        });
        continue;
      }
      const next = await prepareAsset(context, source, targetId, asset);
      if (!next) continue;
      assets.push(next.record);
      prepared.push(next);
    }

    const outcome = await importRecord(context, {
      type: "release",
      sourceId: release.id,
      ...(release.updatedAt !== undefined ? { sourceUpdatedAt: release.updatedAt } : {}),
      targetKind: "release",
      targetId,
      label: where,
      collection: context.repository.releases,
      record: releaseRecord(context, release, author.actor, targetId, defaultBranch, assets),
    });

    if (outcome === "imported") {
      for (const asset of prepared) {
        await recordAssetLedger(context, asset.source, asset.record.id);
        context.report.tallies.asset.imported += 1;
      }
    } else if (prepared.length > 0) {
      context.report.notes.push(
        `${prepared.length} asset file(s) of ${where} were downloaded but the release was not written; they were left on disk unused`,
      );
    }
  }
}
