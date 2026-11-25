/**
 * Import a Forgejo/Gitea/GitHub repository into Korrekt (0068).
 *
 *   bun scripts/import.ts --from https://git.example.com \
 *     --token "$TOKEN" --repository acme/widgets --users authors.json --dry-run
 *
 * Run it where the app runs (`docker compose exec -T app bun scripts/import.ts …`): the
 * store address comes from the environment, and on the compose network it is a service
 * name the host cannot reach.
 *
 * The first run should be `--dry-run`. It writes nothing and prints the authors that have
 * no entry in the map; without those entries the records they wrote cannot be imported
 * without guessing who they are, and guessing is exactly what 0068 forbids.
 */

import { config } from "../src/config";
import { configuredObjectStore } from "../src/store/object-store";
import { createEnrouteClient } from "../src/enroute/api/client";
import { AuthorMapError, loadAuthorMap, type AuthorMap } from "../src/import/authors";
import {
  IMPORT_SOURCE_TYPES,
  createImportLedger,
  type ImportSourceType,
} from "../src/import/ledger";
import { runImport, type ImportReport } from "../src/import/run";
import { createSourceClient, SourceError } from "../src/import/source";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { loadMigrations, migrate } from "../src/store/migrate";
import { rqliteDriver, waitForStore } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";

export interface ImportArgs {
  from: string;
  token?: string;
  repository: string;
  owner?: string;
  users?: string;
  gitUser?: string;
  dryRun: boolean;
  /** Create the owning group when the source owner is an organisation. */
  createOwner?: boolean;
  /** A Korrekt login to administer that group, when the source does not name one. */
  ownerAdmin?: string;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

class HelpRequested extends Error {}

const USAGE = `usage: bun scripts/import.ts --from <base-url> --token <token> --repository <owner/name> \\
         [--owner <korrekt-owner>] [--users <map.json>] [--git-user <login>] [--dry-run] \\
         [--create-owner] [--owner-admin <login>]

  --from        Forgejo/Gitea web URL (the client appends /api/v1), an API URL ending
                in /api/v1 or /api/v3, or https://api.github.com
  --token       A token with repository read access. Falls back to KORREKT_IMPORT_TOKEN.
  --repository  owner/name on the source.
  --owner       Korrekt owner to import into; the source owner when omitted.
  --users       JSON object mapping source logins to Korrekt logins.
  --git-user    Username for the Git fetch's basic auth. Defaults to x-access-token,
                which GitHub accepts; a Forgejo token may need its owner's login.
  --dry-run     Read the source and print what would happen. Writes nothing.
  --create-owner  Create the owning group from the source organisation (members and
                admins, mapped logins only). Without it an unknown owner is refused.
  --owner-admin   A Korrekt login to administer that group. Needed when the source does
                not name its owners (Forgejo lists members, not owners).

The import is one-way, admin-run and resumable: a second run skips what the ledger has
already recorded. See docs/admin/import.md.`;

function nextValue(argv: string[], index: number, flag: string): [string, number] {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new UsageError(`${flag} needs a value`);
  }
  return [next, index + 2];
}

export function parseImportArgs(argv: string[]): ImportArgs {
  const parsed: Partial<ImportArgs> = { dryRun: false };
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index] ?? "";
    if (arg === "--help" || arg === "-h") throw new HelpRequested(USAGE);
    if (arg === "--dry-run") {
      parsed.dryRun = true;
      index += 1;
      continue;
    }
    if (arg === "--create-owner") {
      parsed.createOwner = true;
      index += 1;
      continue;
    }

    const separator = arg.indexOf("=");
    const flag = separator > 0 ? arg.slice(0, separator) : arg;
    const inline = separator > 0 ? arg.slice(separator + 1) : undefined;
    const take = (): string => {
      if (inline !== undefined && inline !== "") return inline;
      const [taken, next] = nextValue(argv, index, flag);
      index = next - 1;
      return taken;
    };

    switch (flag) {
      case "--from":
        parsed.from = take();
        break;
      case "--token":
        parsed.token = take();
        break;
      case "--repository":
        parsed.repository = take();
        break;
      case "--owner":
        parsed.owner = take();
        break;
      case "--users":
        parsed.users = take();
        break;
      case "--git-user":
        parsed.gitUser = take();
        break;
      case "--owner-admin":
        parsed.ownerAdmin = take();
        break;
      default:
        throw new UsageError(`unknown argument "${arg}"\n\n${USAGE}`);
    }
    index += 1;
  }

  if (!parsed.from) throw new UsageError(`--from is required\n\n${USAGE}`);
  if (!parsed.repository) throw new UsageError(`--repository is required\n\n${USAGE}`);
  return parsed as ImportArgs;
}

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

async function main(): Promise<void> {
  const args = parseImportArgs(process.argv.slice(2));
  const token = args.token ?? process.env.KORREKT_IMPORT_TOKEN;
  if (!token) throw new UsageError("--token is required (or set KORREKT_IMPORT_TOKEN)");

  let authors: AuthorMap = new Map();
  if (args.users) authors = await loadAuthorMap(args.users);

  const source = createSourceClient({
    from: args.from,
    token,
    repository: args.repository,
  });
  const enroute = createEnrouteClient({ address: config.grpcAddress });
  const driver = rqliteDriver({ url: config.storeUrl });
  const now = () => Math.floor(Date.now() / 1000);

  try {
    await waitForStore(driver);
    await migrate({
      driver,
      owner: `import-${process.pid}`,
      now: now(),
      expectedVersion: EXPECTED_SCHEMA_VERSION,
      migrations: loadMigrations(),
    });
    const store = await createSqlStore({
      driver,
      now,
      dataDir: config.dataDir,
      objects: configuredObjectStore(),
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });

    try {
      const report = await runImport({
        source,
        store,
        ledger: createImportLedger(driver),
        enroute,
        authors,
        ...(args.owner ? { owner: args.owner } : {}),
        ...(args.createOwner ? { createOwner: true } : {}),
        ...(args.ownerAdmin ? { ownerAdmin: args.ownerAdmin } : {}),
        dryRun: args.dryRun,
        now,
        gitCredentials: { username: args.gitUser ?? "x-access-token", password: token },
      });
      console.log(formatReport(report).join("\n"));
      if (report.failures.length > 0) process.exitCode = 1;
    } finally {
      await store.close();
    }
  } finally {
    enroute.close();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (error instanceof HelpRequested) {
      console.log(error.message);
      process.exitCode = 0;
    } else if (error instanceof UsageError) {
      console.error(error.message);
      process.exitCode = 2;
    } else if (error instanceof SourceError || error instanceof AuthorMapError) {
      console.error(error.message);
      process.exitCode = 1;
    } else if (error instanceof Error) {
      // An operator-facing CLI reports the message; a stack trace here is noise for the
      // person running it and hides the sentence that says what to fix.
      console.error(error.message);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
}
