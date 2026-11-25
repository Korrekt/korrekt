/**
 * The import itself (0068).
 *
 * Order matters: labels and milestones before issues, because issues reference them;
 * issues and pulls before their comments and reviews, because those reference a number.
 * Every write goes through the store's collections — the same seam the REST routes use —
 * so search and the store's own invariants are maintained. Nothing here writes SQL except
 * the ledger, which is the importer's own table.
 *
 * The run is resumable and never destructive. Before each record it asks the ledger, and
 * a target that already exists is left alone and reported.
 *
 * The passes live beside this file; this is the order they run in and the report they fill.
 */

import { repositoryBaseFrom } from "../source";
import { importOwnerGroup, importCollaborators, importHooks, importTeams } from "./access";
import { importIssues, importLabels, importMilestones } from "./content";
import { importPulls } from "./pulls";
import { importReleases } from "./releases";
import { importGit, importRepository } from "./repository";
import { OWNER_NAME, REPOSITORY_NAME, advanceCounter, emptyTallies } from "./shared";
import type { Context, ImportReport, RunImportOptions } from "./types";

export type {
  ChangedRecord,
  ImportEnroute,
  ImportReport,
  ImportTally,
  RunImportOptions,
  SkippedRecord,
  UnmappedAuthor,
} from "./types";

export async function runImport(options: RunImportOptions): Promise<ImportReport> {
  const sourceApi = options.source.apiBase;
  const sourceRepository = await options.source.repository();
  if (!sourceRepository.fullName.includes("/")) {
    throw new Error("the source did not name the repository as owner/name");
  }
  const sourceBase = repositoryBaseFrom(sourceApi, sourceRepository.fullName);
  const name = sourceRepository.name || sourceRepository.fullName.split("/")[1] || "";
  if (!REPOSITORY_NAME.test(name)) {
    throw new Error(`the source repository name "${name}" is not a valid Korrekt repository name`);
  }
  const owner = options.owner?.trim() || sourceRepository.owner;
  if (!OWNER_NAME.test(owner)) {
    throw new Error(`--owner "${owner}" is not a valid Korrekt owner`);
  }

  const targetKey = `${owner}/${name}`;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const dryRun = options.dryRun === true;
  const entries = await options.ledger.entries(sourceBase);

  const report: ImportReport = {
    dryRun,
    sourceApi,
    sourceRepository: sourceRepository.fullName,
    targetRepository: targetKey,
    repository: "exists",
    tallies: emptyTallies(),
    unmappedAuthors: [],
    missingAccounts: [],
    skipped: [],
    failures: [],
    changed: [],
    preserved: [],
    notes: [],
    wouldCreate: [],
  };

  const context: Context = {
    sourceBase,
    sourceApi,
    targetKey,
    store: options.store,
    repository: options.store.repo(targetKey),
    ledger: options.ledger,
    entries,
    authors: options.authors,
    report,
    dryRun,
    now,
    unmapped: new Map(),
    safeIssues: new Set(),
    safePulls: new Set(),
  };

  // `--create-owner` is the one write that happens before the repository: the owner has
  // to exist for everything else. A dry run reports it and creates nothing.
  if (options.createOwner) {
    await importOwnerGroup(context, options.source, {
      ...(options.ownerAdmin ? { ownerAdmin: options.ownerAdmin } : {}),
    });
  }

  // The REST route refuses an owner that is neither an account nor a group, because a
  // repository under a name nobody holds is invisible to everyone but a site admin. The
  // CLI has to ask the same question before it writes anything — in a dry run too, so
  // that a typo is caught by the run that promises to change nothing.
  const [ownerAccount, ownerGroup] = await Promise.all([
    options.store.users.get(owner),
    options.store.groups.get(owner),
  ]);
  if (!ownerAccount && !ownerGroup) {
    throw new Error(
      `Korrekt has no account or group named "${owner}". Create it, or pass --owner with an owner that exists; nothing was imported.`,
    );
  }

  const mappedTargets = [...new Set(options.authors.values())].sort((left, right) =>
    left.localeCompare(right),
  );
  for (const login of mappedTargets) {
    if (!(await options.store.users.get(login))) report.missingAccounts.push(login);
  }

  await importRepository(context, options.enroute, sourceRepository);
  await importGit(context, options.enroute, sourceRepository, options.gitCredentials);
  await importLabels(context, options.source);
  await importMilestones(context, options.source);
  const highestIssue = await importIssues(context, options.source);
  const highestPull = await importPulls(context, options.source, sourceRepository.fullName);
  // Releases run last: their assets can be large, and a source that serves the review
  // state but not its releases must not leave the issues half-imported. Tags were
  // fetched above, so a release's target can be resolved here.
  await importReleases(
    context,
    options.source,
    sourceRepository.defaultBranch.replace(/^refs\/heads\//, "") || "main",
  );
  // Access last: these attach to a repository that now exists, and a source that refuses
  // its organisation endpoints must not leave the review state half-imported.
  await importTeams(context, options.source);
  await importCollaborators(context, options.source);
  await importHooks(context, options.source);
  if (!dryRun) {
    await advanceCounter(context.repository, "issue", Math.max(highestIssue, highestPull));
  }

  report.unmappedAuthors = [...context.unmapped.values()].sort((left, right) =>
    left.login.localeCompare(right.login),
  );
  return report;
}
