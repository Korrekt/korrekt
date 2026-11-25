import type { UserRecord } from "../../../store/types";
import { ownerOf, type ApiDeps } from "../helpers";

export function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed;
}

export function emailList(
  record: UserRecord | undefined,
  idpEmail: string | undefined,
): Array<Record<string, unknown>> {
  const entries = (record?.emails ?? []).map((entry) => ({
    email: entry.address,
    primary: entry.primary,
    verified: entry.verified,
    visibility: entry.visibility,
    // The token is deliberately not exposed here; the verification page carries it.
  }));

  // The address the IdP asserted counts as verified, and is the implicit primary until an
  // account adds one of its own.
  if (idpEmail && !entries.some((entry) => entry.email === idpEmail.toLowerCase())) {
    entries.unshift({
      email: idpEmail,
      primary: entries.every((entry) => !entry.primary),
      verified: true,
      visibility: "private",
    });
  }

  return entries;
}

/**
 * Whether a login names somebody this deployment knows.
 *
 * `userJson` can describe any handle, which is right for an author row inside a record
 * but wrong for `/users/:login`: synthesising a profile for every typed string turned a
 * typo into a person with a face and "0 repositories". A login is known when it has an
 * account record, owns or created a repository, appears in a group or team roster, has a
 * session, or is the caller. Nothing here decides access — the policy does that (D5);
 * this only answers "is there a person at this address".
 */
export async function knownAccount(
  deps: ApiDeps,
  login: string,
  caller: string | undefined,
): Promise<boolean> {
  const wanted = login.toLowerCase();
  if (caller && caller.toLowerCase() === wanted) return true;
  if (await deps.store.users.get(login)) return true;

  for (const meta of await deps.store.repositories.list()) {
    if (
      ownerOf(meta.key).toLowerCase() === wanted ||
      meta.createdBy.login.toLowerCase() === wanted
    ) {
      return true;
    }
  }
  for (const group of await deps.store.groups.list()) {
    if (
      group.key.toLowerCase() === wanted ||
      (group.members ?? []).some((member) => member.toLowerCase() === wanted) ||
      (group.admins ?? []).some((admin) => admin.toLowerCase() === wanted)
    ) {
      return true;
    }
  }
  for (const team of await deps.store.teams.list()) {
    if (
      team.group.toLowerCase() === wanted ||
      team.members.some((member) => member.toLowerCase() === wanted) ||
      team.maintainers.some((maintainer) => maintainer.toLowerCase() === wanted)
    ) {
      return true;
    }
  }
  for (const session of await deps.store.sessions.list()) {
    if (session.login.toLowerCase() === wanted) return true;
  }
  for (const edge of await deps.store.follows.list()) {
    if (edge.follower.toLowerCase() === wanted || edge.followee.toLowerCase() === wanted) {
      return true;
    }
  }
  return false;
}
