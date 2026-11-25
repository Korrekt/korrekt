/** The repository itself: Enroute's copy, the store's metadata row, and the Git fetch (0068). */

import { bootstrapDefaultProtection, normaliseTopics } from "../../api/v3/repos";
import { putWithAuditInput } from "../../api/v3/helpers";
import { EnrouteError } from "../../enroute/grpc/status";
import { ledgerKey } from "../ledger";
import { gitUrlFrom, type SourceClient } from "../source";
import type { RepositoryMeta, Visibility } from "../../store/types";
import { IMPORT_ACTOR, PREFIXES, fail, skip } from "./shared";
import type { Context, ImportEnroute, RunImportOptions } from "./types";

function repositoryMeta(
  targetKey: string,
  source: {
    description: string;
    homepage: string;
    topics: string[];
    private: boolean;
    visibility?: Visibility;
    archived: boolean;
    defaultBranch: string;
    createdAt?: number;
    updatedAt?: number;
  },
  now: number,
): RepositoryMeta {
  return {
    id: targetKey,
    key: targetKey,
    description: source.description,
    ...(source.homepage ? { homepage: source.homepage } : {}),
    ...(source.topics.length > 0 ? { topics: source.topics } : {}),
    // A source that names its rung is believed; one that predates the ladder sent only
    // `private`, and "private" is the rung that grants the fewest people access — an
    // import must not widen what the source kept shut.
    visibility: source.visibility ?? (source.private ? "private" : "public"),
    private: (source.visibility ?? (source.private ? "private" : "public")) !== "public",
    archived: source.archived,
    defaultBranch: source.defaultBranch.replace(/^refs\/heads\//, "") || "main",
    createdAt: source.createdAt ?? now,
    updatedAt: source.updatedAt ?? source.createdAt ?? now,
    createdBy: IMPORT_ACTOR,
    version: 1,
  };
}

export async function importRepository(
  context: Context,
  enroute: ImportEnroute,
  source: Awaited<ReturnType<SourceClient["repository"]>>,
): Promise<void> {
  const existing = await context.store.repositories.get(context.targetKey);
  if (existing) {
    context.report.repository = "exists";
    const ours =
      existing.createdBy.sub === IMPORT_ACTOR.sub &&
      existing.createdBy.login === IMPORT_ACTOR.login;
    if (ours) {
      // Repair the two writes a crash can leave behind: a ledger row that never landed
      // and the default protection. Neither is news, so neither is reported as created.
      if (!context.entries.has(ledgerKey("repository", source.fullName))) {
        try {
          await context.ledger.record({
            sourceBase: context.sourceBase,
            sourceType: "repository",
            sourceId: source.fullName,
            repository: context.targetKey,
            targetKind: "repository",
            targetId: context.targetKey,
            importedAt: context.now(),
          });
        } catch (error) {
          fail(context, "repository", source.fullName, error);
        }
      }
      try {
        await bootstrapDefaultProtection(
          { store: context.store },
          context.targetKey,
          existing.defaultBranch,
        );
      } catch (error) {
        fail(context, "repository", source.fullName, error);
      }
    }
    return;
  }

  // Topics are normalised to GitHub's rules here, the same way `PUT /topics` does. A
  // source topic the API would refuse is dropped with a note rather than failing an
  // otherwise complete repository import.
  const topics = normaliseTopics(source.topics);
  if (topics === null) {
    context.report.notes.push(
      "the source's topics did not fit Korrekt's topic rules and were not imported",
    );
  }

  if (context.dryRun) {
    context.report.repository = "would-create";
    return;
  }

  const defaultBranch = source.defaultBranch.replace(/^refs\/heads\//, "") || "main";
  try {
    await enroute.createRepository({
      key: context.targetKey,
      defaultBranch: `refs/heads/${defaultBranch}`,
    });
  } catch (error) {
    // A crash between Enroute's create and the store's row leaves the repository in
    // Enroute. If it is there, the run continues and writes the metadata it lacks.
    if (!enroute.getRepository || !(await enroute.getRepository(context.targetKey))) throw error;
  }
  await putWithAuditInput(
    { store: context.store },
    context.store.repositories,
    repositoryMeta(context.targetKey, { ...source, topics: topics ?? [] }, context.now()),
    0,
    {
      at: context.now(),
      actor: { sub: IMPORT_ACTOR.sub, login: IMPORT_ACTOR.login },
      action: "import.repository",
      scope: context.targetKey,
      target: context.targetKey,
      detail: {
        source: context.sourceBase,
        source_type: "repository",
        source_id: source.fullName,
        target_kind: "repository",
        target_id: context.targetKey,
      },
    },
  );
  context.report.repository = "created";
  // A repository created here gets the same default trunk protection as one created
  // through the API. The source's own rules are not copied; 0068 says so.
  await bootstrapDefaultProtection({ store: context.store }, context.targetKey, defaultBranch);
  try {
    await context.ledger.record({
      sourceBase: context.sourceBase,
      sourceType: "repository",
      sourceId: source.fullName,
      repository: context.targetKey,
      targetKind: "repository",
      targetId: context.targetKey,
      importedAt: context.now(),
    });
  } catch (error) {
    // The repository exists and the Git fetch has not run yet. Aborting here would make
    // the next run see an existing repository with no ledger row and refuse to fetch, so
    // the failure is reported and the run continues to the part that can still work.
    fail(context, "repository", source.fullName, error);
  }
}

export async function importGit(
  context: Context,
  enroute: ImportEnroute,
  source: Awaited<ReturnType<SourceClient["repository"]>>,
  gitCredentials: RunImportOptions["gitCredentials"],
): Promise<void> {
  if (context.dryRun) return;
  // A repository this deployment created for the import is the only one whose refs may be
  // moved. Fetching into a repository that was already here would make an import into
  // somebody's existing project capable of rewinding its branches; that is a mirror's
  // behaviour (D44), not an import's.
  const existing = await context.store.repositories.get(context.targetKey);
  const createdByImport =
    context.report.repository === "created" ||
    context.entries.has(ledgerKey("repository", source.fullName)) ||
    (existing?.createdBy.sub === IMPORT_ACTOR.sub &&
      existing.createdBy.login === IMPORT_ACTOR.login);
  if (!createdByImport) {
    skip(
      context,
      "repository",
      source.fullName,
      "the target repository already existed and was not created by an import; its Git refs were left untouched",
    );
    return;
  }
  // A completed fetch is recorded, so a rerun does not rewind branches somebody has
  // pushed since. A failed fetch is not recorded, so the next run retries it.
  if (context.entries.has(ledgerKey("refs", source.fullName))) {
    context.report.notes.push(
      "Git refs were imported by an earlier run and were not fetched again; use a mirror (0048) to keep refs current",
    );
    return;
  }
  if (!enroute.fetchFromRemote) {
    fail(context, "repository", source.fullName, "this Enroute client cannot fetch from a remote");
    return;
  }
  try {
    const outcomes = await enroute.fetchFromRemote({
      key: context.targetKey,
      upstream: gitUrlFrom(context.sourceApi, source.fullName),
      prefixes: PREFIXES,
      ...(gitCredentials ? { credentials: gitCredentials } : {}),
    });
    context.report.fetch = {
      refs: outcomes.length,
      rejected: outcomes
        .filter((outcome) => outcome.status === "STATUS_REJECTED")
        .map((outcome) => ({ ref: outcome.ref, message: outcome.message ?? "refused" })),
    };
    try {
      await context.ledger.record({
        sourceBase: context.sourceBase,
        sourceType: "refs",
        sourceId: source.fullName,
        repository: context.targetKey,
        targetKind: "refs",
        targetId: context.targetKey,
        importedAt: context.now(),
      });
    } catch (error) {
      fail(context, "refs", source.fullName, error);
    }
  } catch (error) {
    // A refused credential is the one fetch failure with a next step the operator may not
    // know: GitHub accepts any username with a token, a Forgejo instance may not.
    const hint =
      error instanceof EnrouteError && (error.code === 7 || error.code === 16)
        ? `${error.message} — if this is a Forgejo token, retry with --git-user <login>`
        : error;
    fail(context, "repository", source.fullName, hint);
  }
}
