/** Who may use the repository afterwards: groups, teams, collaborators and hooks (0068). */

import { ledgerKey } from "../ledger";
import type { SourceClient } from "../source";
import type { CollaboratorRecord, GroupRecord, TeamRecord, WebhookRecord } from "../../store/types";
import {
  IMPORT_ACTOR,
  importRecord,
  mappedLogin,
  mappedLogins,
  noteUnmapped,
  skip,
} from "./shared";
import type { Context } from "./types";

/**
 * The events this forge emits. A source hook restricted to events Korrekt never sends is
 * reported rather than imported as a hook that will never fire.
 */
const SUPPORTED_HOOK_EVENTS = new Set([
  "push",
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "release",
  "repository",
  "*",
]);

/** A stable numeric hook id: the source's id is not a number this forge can reuse. */
function hookIdFor(sourceId: string): string {
  return String(
    Number.parseInt(
      new Bun.CryptoHasher("sha256").update(`hook:${sourceId}`).digest("hex").slice(0, 8),
      16,
    ) % 2_000_000_000,
  );
}

/**
 * Creates the owning group from the source organisation (0068).
 *
 * The group is Korrekt-managed: the import is what knows the roster, and the deployment's
 * IdP may never have heard of the source's groups. Admins are the source's owners where it
 * names them, plus `--owner-admin`; without one the group is not created, because a group
 * nobody can administer is worse than the refusal it replaces.
 */
export async function importOwnerGroup(
  context: Context,
  source: SourceClient,
  options: { ownerAdmin?: string },
): Promise<void> {
  const owner = context.targetKey.split("/")[0] as string;
  const org = await source.organisation();
  if (!org) {
    throw new Error(
      `--create-owner was given, but the source owner "${owner}" is not an organisation. Create the account or group first.`,
    );
  }
  const members = mappedLogins(
    context,
    org.members.map((login) => ({ login })),
    `group "${owner}" membership`,
  );
  const admins = [
    ...new Set(
      [
        ...org.admins.map((login) => mappedLogin(context, login)),
        (options.ownerAdmin ?? "").trim() || undefined,
      ].filter((login): login is string => login !== undefined && login !== ""),
    ),
  ].sort();
  if (admins.length === 0) {
    throw new Error(
      "the source did not name an owner this deployment can map; pass --owner-admin <login> so the created group has an administrator",
    );
  }
  const record: GroupRecord = {
    id: owner,
    key: owner,
    version: 1,
    name: org.name || owner,
    description: org.description,
    membershipSource: "korrekt",
    members: [...new Set([...members, ...admins])].sort(),
    admins,
    createdAt: context.now(),
    createdBy: IMPORT_ACTOR,
  };
  await importRecord(context, {
    type: "organisation",
    sourceId: org.key,
    targetKind: "group",
    targetId: owner,
    label: `group "${owner}"`,
    collection: context.store.groups,
    record,
  });
}

/** Teams of the same group that can use the imported repository, with their grants. */
export async function importTeams(context: Context, source: SourceClient): Promise<void> {
  const owner = context.targetKey.split("/")[0] as string;
  if (!(await context.store.groups.get(owner))) return;
  for (const team of await source.teams()) {
    const slug = team.slug.toLowerCase();
    const record: TeamRecord = {
      id: `${owner}/${slug}`,
      version: 1,
      group: owner,
      slug,
      name: team.name || slug,
      description: team.description,
      members: mappedLogins(
        context,
        team.members.map((login) => ({ login })),
        `team "${slug}" membership`,
      ),
      maintainers: mappedLogins(
        context,
        team.maintainers.map((login) => ({ login })),
        `team "${slug}" maintainers`,
      ),
      // The grant is for the repository this run imports; a source team may use others
      // that are not imported here, and inventing grants for them would be a guess.
      repositories: [{ repo: context.targetKey, permission: team.permission }],
      createdAt: context.now(),
      updatedAt: context.now(),
    };
    await importRecord(context, {
      type: "team",
      sourceId: team.id,
      targetKind: "team",
      targetId: record.id,
      label: `team "${slug}"`,
      collection: context.store.teams,
      record,
    });
  }
}

/** Per-user grants, mapped through the same author map as every other person. */
export async function importCollaborators(context: Context, source: SourceClient): Promise<void> {
  let collaborators;
  try {
    collaborators = await source.collaborators();
  } catch (error) {
    // A repository read token often cannot see collaborators; that is not a reason to
    // lose the rest of the repository. The report says what did not arrive.
    context.report.notes.push(
      `collaborators were not imported: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  for (const collaborator of collaborators) {
    const login = mappedLogin(context, collaborator.login);
    if (!login) {
      noteUnmapped(context, collaborator.login, `collaborator on ${context.targetKey}`);
      skip(context, "collaborator", collaborator.login, "the source login has no entry in --users");
      continue;
    }
    const record: CollaboratorRecord = {
      id: `${context.targetKey}:${login}`,
      version: 1,
      repo: context.targetKey,
      login,
      permission: collaborator.permission,
      createdAt: context.now(),
      updatedAt: context.now(),
    };
    await importRecord(context, {
      type: "collaborator",
      sourceId: collaborator.login,
      targetKind: "collaborator",
      targetId: record.id,
      label: `collaborator "${login}" (${collaborator.permission})`,
      collection: context.store.collaborators,
      record,
    });
  }
}

/**
 * Repository hooks, without their secrets.
 *
 * Neither product returns a hook's secret, so what lands here is unverified until the
 * receiver's secret is set. That is said in the report rather than in a log line: a hook
 * whose deliveries fail every signature check looks like a broken forge otherwise.
 */
export async function importHooks(context: Context, source: SourceClient): Promise<void> {
  let hooks;
  try {
    hooks = await source.hooks();
  } catch (error) {
    context.report.notes.push(
      `webhooks were not imported: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  for (const hook of hooks) {
    const events = [...new Set(hook.events)].filter((event) => SUPPORTED_HOOK_EVENTS.has(event));
    if (events.length === 0) {
      skip(
        context,
        "webhook",
        hook.id,
        `it listens only for events this forge does not emit (${hook.events.join(", ") || "none"})`,
      );
      continue;
    }
    const existing = (await context.repository.webhooks.list()).find(
      (candidate) => candidate.url === hook.url,
    );
    if (existing && !context.entries.has(ledgerKey("webhook", hook.id))) {
      context.report.tallies.webhook.existing += 1;
      context.report.preserved.push({ type: "webhook", id: hook.id });
      continue;
    }
    const record: WebhookRecord = {
      id: hookIdFor(hook.id),
      version: 1,
      url: hook.url,
      events,
      active: hook.active,
      // Empty means "unsigned", which is exactly what a hook whose secret cannot be read
      // is; the receiver's secret has to be set here.
      secretCiphertext: "",
      createdAt: context.now(),
      updatedAt: context.now(),
    };
    const outcome = await importRecord(context, {
      type: "webhook",
      sourceId: hook.id,
      targetKind: "webhook",
      targetId: record.id,
      label: `webhook ${hook.url}`,
      collection: context.repository.webhooks,
      record,
    });
    if (outcome === "imported") {
      context.report.notes.push(
        `webhook ${hook.url} was imported without its secret; set it here before the receiver verifies signatures`,
      );
    }
  }
}
