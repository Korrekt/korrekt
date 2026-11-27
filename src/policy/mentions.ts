import type { ApiDeps } from "../api/v3/helpers";
import type { BlockRecord } from "../store/types";
import { notify } from "./notifications";

/**
 * Mentions notify the person they name (0105).
 *
 * `@login` in a body is a claim that somebody should read it; without a notification the
 * claim is a string. The search index already finds the text, which is why the roadmap
 * called this out as the gap between "searchable" and "notified".
 *
 * Three rules keep it from becoming noise:
 *
 * - **A code span or a fence is not a mention.** GitHub's own rule, and the reason is
 *   obvious the moment somebody pastes a diff: `@scope/pkg` and `git commit -m "@fix"`
 *   are not people.
 * - **Only a login that exists here is told.** A typo, or a GitHub handle this forge has
 *   never seen, must not create a notification row nobody can open.
 * - **A block hides the mention.** A person who blocked the author (0087) is not told
 *   what they wrote; the block already hides their records, and a notification is a record
 *   about them.
 */

/** GitHub's login alphabet: letters, digits and hyphens, not starting or ending with one. */
const MENTION = /@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)/g;

/** A line at column zero up to three fence markdown accepts, then the fence itself. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The logins a body names, in the order they first appear and without repeats.
 *
 * Fenced blocks and inline code are removed first, so what is left is the prose a reader
 * would see. An email address (`me@example.com`) is not a mention either: the `@` has to
 * start the token.
 */
export function mentionsOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const prose: string[] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const open = FENCE.exec(line);
    if (fence === undefined && open) {
      fence = open[1];
      continue;
    }
    if (fence !== undefined) {
      if (open && open[1]?.[0] === fence[0] && (open[1]?.length ?? 0) >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    prose.push(line.replace(/`[^`\n]*`/g, ""));
  }

  const text_ = prose.join("\n");
  const found: string[] = [];
  for (const match of text_.matchAll(MENTION)) {
    const login = match[1];
    if (!login) continue;
    // `me@example.com` and `git@github.com` are addresses: the `@` must not follow a word.
    const before = match.index === 0 ? "" : text_[match.index - 1];
    if (before && /[A-Za-z0-9._%+-]/.test(before)) continue;
    if (!found.includes(login)) found.push(login);
  }
  return found;
}

/**
 * Notifies everybody a body names, minus the author, the blocked and the unknown.
 *
 * Best effort in the same way every notification is (D26): a mention that cannot be
 * written must not fail the comment it was in.
 */
export async function notifyMentions(
  deps: ApiDeps,
  input: {
    text: string;
    actor: string;
    repo: string;
    subjectType: "issue" | "pull";
    subjectNumber: number;
    title: string;
    url: string;
  },
): Promise<void> {
  const logins = mentionsOf(input.text).filter((login) => login !== input.actor);
  if (logins.length === 0) return;

  // 0087: a block is one-directional and private; the blocked person simply is not told
  // about the blocker's words. Read once — it is the same list for every name in the body.
  let edges: BlockRecord[] = [];
  try {
    edges = await deps.store.blocks.list();
  } catch {
    // A store that cannot answer is a mention not sent, never a failed comment.
    return;
  }
  const reachable: string[] = [];
  for (const login of logins) {
    try {
      const hidden = edges.some(
        (row) =>
          (row.blocker === input.actor && row.blocked === login) ||
          (row.blocker === login && row.blocked === input.actor),
      );
      if (hidden) continue;
      if (!(await deps.store.users.get(login))) continue;
      reachable.push(login);
    } catch {
      continue;
    }
  }
  if (reachable.length === 0) return;

  await notify(deps, {
    logins: reachable,
    actor: input.actor,
    repo: input.repo,
    subjectType: input.subjectType,
    subjectNumber: input.subjectNumber,
    reason: "mention",
    title: input.title,
    url: input.url,
  });
}
