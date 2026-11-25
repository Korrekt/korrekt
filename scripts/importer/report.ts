import { IMPORT_SOURCE_TYPES, type ImportSourceType } from "../../src/import/ledger";
import type { ImportReport } from "../../src/import/run";

function tallyLine(type: ImportSourceType, report: ImportReport): string | undefined {
  const tally = report.tallies[type];
  if (tally.imported + tally.existing + tally.skipped + tally.failed === 0) return undefined;
  const verb = report.dryRun ? "would import" : "imported";
  return (
    `  ${type.padEnd(15)} ${verb} ${tally.imported}, ` +
    `${tally.existing} already, ${tally.skipped} skipped, ${tally.failed} failed`
  );
}

export function formatReport(report: ImportReport): string[] {
  const lines: string[] = [];
  lines.push(
    `Source:     ${report.sourceRepository} at ${report.sourceApi}`,
    `Target:     ${report.targetRepository}`,
    `Repository: ${report.repository}`,
  );
  if (report.fetch) {
    lines.push(
      `Git refs:   ${report.fetch.refs} changed, ${report.fetch.rejected.length} rejected`,
    );
    for (const rejected of report.fetch.rejected) {
      lines.push(`            ${rejected.ref}: ${rejected.message}`);
    }
  }

  const counts = IMPORT_SOURCE_TYPES.map((type) => tallyLine(type, report)).filter(
    (line): line is string => line !== undefined,
  );
  if (counts.length > 0) lines.push("", "Records:", ...counts);

  if (report.unmappedAuthors.length > 0) {
    const total = report.unmappedAuthors.reduce((sum, author) => sum + author.records, 0);
    lines.push(
      "",
      `Unmapped source logins (${report.unmappedAuthors.length} logins, ${total} references):`,
    );
    for (const author of report.unmappedAuthors) {
      lines.push(`  ${author.login} — ${author.records} (${author.examples.join(", ")})`);
    }
    lines.push("  Add them to --users; their records were not attributed to anyone else.");
  }

  if (report.missingAccounts.length > 0) {
    lines.push(
      "",
      `Mapped logins with no account yet (${report.missingAccounts.length}): ${report.missingAccounts.join(", ")}`,
      "  Their records were imported; each profile resolves when that person signs in.",
    );
  }

  if (report.skipped.length > 0) {
    lines.push("", `Skipped records (${report.skipped.length}):`);
    for (const record of report.skipped.slice(0, 50)) {
      lines.push(`  ${record.type} ${record.id}: ${record.reason}`);
    }
    if (report.skipped.length > 50) lines.push(`  … and ${report.skipped.length - 50} more`);
  }

  if (report.preserved.length > 0) {
    lines.push(
      "",
      `Already present and left untouched (${report.preserved.length}):`,
      ...report.preserved.slice(0, 20).map((record) => `  ${record.type} ${record.id}`),
    );
  }

  if (report.changed.length > 0) {
    lines.push(
      "",
      `Changed at the source since import, not overwritten (${report.changed.length}):`,
      ...report.changed.slice(0, 20).map((record) => `  ${record.type} ${record.id}`),
    );
  }

  if (report.dryRun && report.wouldCreate.length > 0) {
    lines.push("", `Would create (${report.wouldCreate.length}):`);
    for (const record of report.wouldCreate.slice(0, 100)) {
      lines.push(`  ${record.label}`);
    }
    if (report.wouldCreate.length > 100) {
      lines.push(`  … and ${report.wouldCreate.length - 100} more`);
    }
  }

  if (report.notes.length > 0) {
    lines.push("", "Notes:", ...report.notes.map((note) => `  ${note}`));
  }

  if (report.failures.length > 0) {
    lines.push("", `Failures (${report.failures.length}):`);
    for (const failure of report.failures) {
      lines.push(`  ${failure.type} ${failure.id}: ${failure.message}`);
    }
  }

  if (report.dryRun) lines.push("", "Dry run: nothing was written.");
  return lines;
}
